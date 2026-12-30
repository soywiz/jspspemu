import "../../emu/global"

import {addressToHex, sprintf} from "../../global/utils";
import {Instructions} from "./cpu_instructions";
import {Memory} from "../memory";
import {Instruction} from "./cpu_instruction";
import {MathFloat, parseIntFormat, xrange} from "../../global/math";
import {getVectorRegs, VectorSize, VfpuConstants, vfpuHalfToFloatBits} from "./cpu_vfpu";

const registerNames = [
    'zero', 'at', 'v0', 'v1', 'a0', 'a1', 'a2', 'a3',
    't0', 't1', 't2', 't3', 't4', 't5', 't6', 't7',
    's0', 's1', 's2', 's3', 's4', 's5', 's6', 's7',
    't8', 't9', 'k0', 'k1', 'gp', 'sp', 'fp', 'ra',
];
const integerPattern = '-?(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|[0-9_]+)';
const labelPattern = '[A-Za-z_][A-Za-z_0-9]*';

export class MipsAssemblerResult {
    constructor(public entrypoint: number) {}
}

export class MipsAssembler {
    private readonly instructions = Instructions.instance;

    assembleToMemory(memory: Memory, startPC: number, lines: string[]): MipsAssemblerResult {
        const labels = new Map<string, number>();
        const program: {address: number; line: string}[] = [];
        let address = startPC, entrypoint = startPC;
        for (const source of lines) {
            const line = source.replace(/[#;].*$/, '').trim();
            if (!line) continue;
            const label = /^(?::(\w+)|(\w+):)$/.exec(line);
            if (label) {
                labels.set(label[1] ?? label[2], address);
            } else if (line === '.entrypoint') {
                entrypoint = address;
            } else {
                // All supported instructions and pseudoinstructions emit one word.
                program.push({address, line});
                address += 4;
            }
        }
        const instructions = program.map(({address, line}) => this.assemble(address, line, labels)[0]);
        for (const {PC, IDATA} of instructions) {
            memory.writeInt32(PC, IDATA);
        }
        return new MipsAssemblerResult(entrypoint);
    }

    assemble(PC: number, line: string, labels = new Map<string, number>()): Instruction[] {
        const parsed = /^\s*([\w.]+)(?:\s+(.*?))?\s*$/.exec(line);
        if (!parsed) throw new Error(`Invalid assembly line '${line}'`);
        const [, name, operands = ''] = parsed;
        if (name === 'nop' && !operands) return [new Instruction(PC, 0)];
        if (name === 'li') {
            return this.assemble(PC, 'addiu ' + operands.replace(',', ', r0,'));
        }
        if (name === 'jalr' && !operands.includes(',')) return this.assemble(PC, `jalr $ra, ${operands}`);

        const instructionType = this.instructions.findByName(name);
        const instruction = new Instruction(PC, instructionType.vm.value);
        const operandsTypes: string[] = [];
        const format = instructionType.format.replace(/[()]/g, '\\$&').replace(/\s+/g, '\\s*')
            .replace(/(%\w+)/g, type => {
                operandsTypes.push(type);
                switch (type) {
                    case '%J': case '%s': case '%d': case '%t': case '%p': case '%r': case '%0':
                        return '(\\$[a-zA-Z0-9]+|r\\d+)';
                    case '%D': case '%S': case '%T': return '(\\$?f\\d+)';
                    case '%i': case '%I': case '%C': case '%c': case '%a': case '%ne': case '%ni': case '%k':
                        return `(${integerPattern})`;
                    case '%j': case '%O': return `(${integerPattern}|${labelPattern})`;
                    default: throw new Error(`Unsupported assembler operand '${type}' for ${name}`);
                }
            });
        const matched = new RegExp(`^${format}$`).exec(operands);
        if (!matched) throw new Error(`Invalid operands for ${name}: '${operands}'`);
        operandsTypes.forEach((type, index) => this.update(instruction, type, matched[index + 1], labels));
        return [instruction];
    }

    private decodeRegister(value: string) {
        const name = value.slice(1).toLowerCase();
        if (name === 's8') return 30;
        const index = /^\d+$/.test(name) ? Number(name) : registerNames.indexOf(name);
        if (index < 0 || index > 31) throw new Error(`Invalid register '${value}'`);
        return index;
    }

    private decodeFloatRegister(value: string) {
        const index = Number(value.replace(/^\$?f/, ''));
        if (index > 31) throw new Error(`Invalid floating-point register '${value}'`);
        return index;
    }

    private decodeInteger(value: string) {
        const negative = value.startsWith('-');
        const magnitude = parseIntFormat((negative ? value.slice(1) : value).toLowerCase());
        if (!Number.isSafeInteger(magnitude)) throw new Error(`Invalid integer '${value}'`);
        return negative ? -magnitude : magnitude;
    }

    private target(instruction: Instruction, operand: string, labels: Map<string, number>, jump: boolean) {
        const address = /^(?:-?\d)/.test(operand) ? this.decodeInteger(operand) : labels.get(operand);
        if (address === undefined) throw new Error(`Unknown label '${operand}'`);
        if ((address & 3) !== 0 || address < 0 || address > 0xffffffff) throw new Error(`Invalid target '${operand}'`);
        const next = (instruction.PC + 4) >>> 0;
        if (jump) {
            if ((next >>> 28) !== (address >>> 28)) throw new Error(`Jump target out of range '${operand}'`);
        } else {
            const delta = (address - next) | 0;
            if (delta < -0x20000 || delta > 0x1fffc) throw new Error(`Branch target out of range '${operand}'`);
        }
        return address;
    }

    private update(instruction: Instruction, type: string, value: string, labels: Map<string, number>) {
        switch (type) {
            case '%J': case '%s': instruction.rs = this.decodeRegister(value); break;
            case '%d': case '%p': case '%r': case '%0': instruction.rd = this.decodeRegister(value); break;
            case '%t': instruction.rt = this.decodeRegister(value); break;
            case '%D': instruction.fd = this.decodeFloatRegister(value); break;
            case '%S': instruction.fs = this.decodeFloatRegister(value); break;
            case '%T': instruction.ft = this.decodeFloatRegister(value); break;
            case '%i': case '%I': instruction.imm16 = this.decodeInteger(value); break;
            case '%a': instruction.pos = this.decodeInteger(value); break;
            case '%ne': instruction.size_e = this.decodeInteger(value); break;
            case '%ni': instruction.size_i = this.decodeInteger(value); break;
            case '%k': instruction.rt = this.decodeInteger(value); break;
            case '%C': case '%c': instruction.vsyscall = this.decodeInteger(value); break;
            case '%O': instruction.branch_address = this.target(instruction, value, labels, false); break;
            case '%j': instruction.jump_address = this.target(instruction, value, labels, true); break;
        }
    }
}

const vfpuSuffixes = ['', '.s', '.p', '.t', '.q'];
const vfpuConditions = ['FL', 'EQ', 'LT', 'LE', 'TR', 'NE', 'GE', 'GT', 'EZ', 'EN', 'EI', 'ES', 'NZ', 'NN', 'NI', 'NS'];
const vfpuControlNames = [
    'SPFX', 'TPFX', 'DPFX', 'CC', 'INF4', 'RSV5', 'RSV6', 'REV',
    'RCX0', 'RCX1', 'RCX2', 'RCX3', 'RCX4', 'RCX5', 'RCX6', 'RCX7',
];
const vfpuSwizzle = ['x', 'y', 'z', 'w'];
const vfpuSwizzleConstants = ['0', '1', '2', '1/2', '3', '1/3', '1/4', '1/6'];
const vfpuSaturation = ['', '[0:1]', 'X', '[-1:1]'];

export class MipsDisassembler {
    private readonly instructions = Instructions.instance;

    private encodeRegister(index: number) { return `$${index}`; }

    private vfpuRegister(register: number, size: VectorSize, matrix = false) {
        const first = getVectorRegs(register, size)[0];
        const bank = (first >>> 2) & 7, column = first & 3, row = first >>> 5;
        const transposed = (register & 32) !== 0;
        const kind = size === VectorSize.Single ? 'S' : matrix ? (transposed ? 'E' : 'M') : (transposed ? 'R' : 'C');
        return `${kind}${bank}${column}${row}`;
    }

    private vfpuControl(index: number) {
        if (index === 127) return 'interlock';
        return vfpuControlNames[index] ?? `$vc${index}`;
    }

    private sourcePrefix(instruction: Instruction, lane: number) {
        const swizzle = instruction.extract(2 * lane, 2);
        const absolute = instruction.extract(8 + lane, 1);
        const constant = instruction.extract(12 + lane, 1);
        const negate = instruction.extract(16 + lane, 1);
        const axis = vfpuSwizzle[swizzle];
        const value = constant ? vfpuSwizzleConstants[swizzle + 4 * absolute] : absolute ? `|${axis}|` : axis;
        return negate ? '-' + value : value;
    }

    private destinationPrefix(instruction: Instruction, lane: number) {
        return vfpuSaturation[instruction.extract(2 * lane, 2)] + (instruction.extract(8 + lane, 1) ? 'M' : '');
    }

    private vfpuRotation(encoding: number, size: VectorSize) {
        const cosine = encoding & 3;
        const sine = (encoding >>> 2) & 3;
        const sineName = (encoding & 16) ? '-s' : 's';
        const lanes = Array.from({length: size}, (_, lane) =>
            lane === cosine ? 'c' : lane === sine || cosine === sine ? sineName : '0');
        return `[${lanes.join(', ')}]`;
    }

    disassemble(instruction: Instruction) {
        if (instruction.IDATA === 0) return 'nop';

        const {PC, IDATA} = instruction;
        const {name, format} = this.instructions.findByData(IDATA, PC);
        const transform = /^vtfm([234])$/.exec(name);
        const vectorSize = instruction.ONE_TWO as VectorSize;
        const operandSize = transform ? Number(transform[1]) as VectorSize : vectorSize;
        const vector = (register: number, size: VectorSize = operandSize) => this.vfpuRegister(register, size);
        const matrix = (register: number) => this.vfpuRegister(register, operandSize, true);
        let mnemonic = name;
        if (transform && vectorSize + 1 === operandSize) mnemonic = `vhtfm${operandSize}`;
        if (name === 'viim' || name === 'vfim') mnemonic += '.s';
        else if (name.startsWith('v') && !name.includes('.') && name !== 'vmfvc' && name !== 'vmtvc' && /%[xyz][a-z]/.test(format)) {
            mnemonic += vfpuSuffixes[operandSize];
        }

        const args = format.replace(/%\w+/g, type => {
            switch (type) {
                case '%J': case '%s': return this.encodeRegister(instruction.rs);
                case '%d': case '%r': case '%p': case '%0': return this.encodeRegister(instruction.rd);
                case '%t': return this.encodeRegister(instruction.rt);
                case '%D': return `$f${instruction.fd}`;
                case '%S': return `$f${instruction.fs}`;
                case '%T': return `$f${instruction.ft}`;
                case '%i': case '%vi': return String(instruction.imm16);
                case '%I': return `0x${instruction.u_imm16.toString(16)}`;
                case '%j': return addressToHex((((PC + 4) & 0xf0000000) | instruction.jump_real) >>> 0);
                case '%O': return addressToHex(instruction.branch_address);
                case '%a': return String(instruction.pos);
                case '%ne': return String(instruction.size_e);
                case '%ni': return String(instruction.size_i);
                case '%C': case '%c': return String(instruction.vsyscall);
                case '%k': return String(instruction.rt);
                case '%Zc': return String(instruction.IMM3);
                case '%Zn': return vfpuConditions[instruction.IMM4];
                case '%v3': return String(instruction.VCMOV_CC);
                case '%v5': return String(instruction.IMM5);
                case '%v8': return String(instruction.IMM8);
                case '%2d': return this.vfpuControl(instruction.IMM7);
                case '%2s': return this.vfpuControl(instruction.VS);
                case '%vk': return VfpuConstants[instruction.IMM5]?.name ?? String(instruction.IMM5);
                case '%vh': {
                    const value = MathFloat.reinterpretIntAsFloat(vfpuHalfToFloatBits(instruction.u_imm16));
                    return Object.is(value, -0) ? '-0' : String(value);
                }
                case '%vr': return this.vfpuRotation(instruction.IMM5, vectorSize);
                case '%vp0': case '%vp1': case '%vp2': case '%vp3':
                    return this.sourcePrefix(instruction, Number(type[3]));
                case '%vp4': case '%vp5': case '%vp6': case '%vp7':
                    return this.destinationPrefix(instruction, Number(type[3]) - 4);
                case '%Xs': return vector(instruction.VT5_2, VectorSize.Single);
                case '%Xq': return vector(instruction.VT5_1, VectorSize.Quad);
                case '%Y': return `${instruction.IMM14 * 4}(${this.encodeRegister(instruction.rs)})`;
                case '%zs': return vector(instruction.VD, VectorSize.Single);
                case '%ys': return vector(instruction.VS, VectorSize.Single);
                case '%xs': return vector(instruction.VT, VectorSize.Single);
                case '%zp': return vector(instruction.VD);
                case '%yp': return vector(instruction.VS);
                case '%xp': return vector(instruction.VT);
                case '%zt': return vector(instruction.VD, VectorSize.Triple);
                case '%yt': return vector(instruction.VS, VectorSize.Triple);
                case '%xt': return vector(instruction.VT, VectorSize.Triple);
                case '%zq': return vector(instruction.VD, VectorSize.Quad);
                case '%yq': return vector(instruction.VS, VectorSize.Quad);
                case '%xq': return vector(instruction.VT, VectorSize.Quad);
                case '%zh': return vector(instruction.VD, vectorSize <= 2 ? VectorSize.Single : VectorSize.Pair);
                case '%zd': return vector(instruction.VD, vectorSize === 1 ? VectorSize.Pair : VectorSize.Quad);
                case '%zm': return matrix(instruction.VD);
                case '%ym': return matrix(instruction.VS);
                case '%tym': return matrix(instruction.VS ^ 32);
                case '%xm': return matrix(instruction.VT);
                default: return `UNHANDLED[${type}]`;
            }
        });
        return args ? `${mnemonic} ${args}` : mnemonic;
    }

    disassembleMemory(memory: Memory, PC: number) {
        return this.disassemble(Instruction.fromMemoryAndPC(memory, PC));
    }

    disassembleMemoryWithAddress(memory: Memory, PC: number) {
        return sprintf("0x%08X[0x%08X]: %s", PC, memory.readInt32(PC), this.disassembleMemory(memory, PC))
    }

    disassembleMemoryWithAddressArray(memory: Memory, PC: number, count: number): string[] {
	    return xrange(0, count).map(n => this.disassembleMemoryWithAddress(memory, PC + n * 4))
    }

    dump(memory: Memory, PC: number, count: number, print: ((msg: String) => void) = (it => console.log(it))) {
	    for (const line of this.disassembleMemoryWithAddressArray(memory, PC, count)) {
            print(line)
        }
    }
}

