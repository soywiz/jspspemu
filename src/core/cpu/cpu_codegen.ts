import {ArrayUtils, BitUtils, MathFloat, xrange} from "../../global/math";
import {ANodeExpr, ANodeExprLValue, ANodeStm, MipsAstBuilder} from "./cpu_ast";
import {CpuStateFields, VFPU_CTRL} from "./cpu_core";
import {Instruction} from "./cpu_instruction";
import {getVectorRegs, VectorSize, VfpuCompareOperation, VfpuConstants, VfpuExponentOperation,
    vfpuHalfToFloatBits, vfpuIdentityMask, VfpuMathOperation, vfpuPrefixConstant} from "./cpu_vfpu";
import {guestMemoryBase, Memory, MemoryFields} from "../memory";

const ast: MipsAstBuilder = new MipsAstBuilder();

function assignGpr(index: number, expr: ANodeStm) { return ast.assignGpr(index, expr); }
function assignFpr(index: number, expr: ANodeStm) { return ast.assignFpr(index, expr); }
function assignFpr_I(index: number, expr: ANodeStm) { return ast.assignFpr_I(index, expr); }
function assignIC(expr: ANodeStm) { return ast.assignIC(expr); }

function fpuBranchCondition(pc: number) { return ast.call(`state.${CpuStateFields.readFpuBranchCondition}`, [imm32(pc)]); }
function scalarArithmetic(i: Instruction, op: '+' | '-' | '*' | '/', method: string) {
    const left = fpr(i.fs), right = fpr(i.ft);
    const fast = binop(left, op, right);
    const accurate = call(`state.${method}`, op === '-' ? [left, right, imm32(1)] : [left, right]);
    return assignFpr(i.fd, ast.raw(`(state.${CpuStateFields.fastScalar} ? ${fast.toJs()} : ${accurate.toJs()})`));
}
function fpr(index: number) { return ast.fpr(index); }
function fpr_i(index: number) { return ast.fpr_i(index); }
function gpr(index: number) { return ast.gpr(index); }
function gpr_f(index: number) { return ast.gpr_f(index); }
function tempr(index: number) { return ast.tempr(index); }
function vfpr(reg: number) { return ast.vfpr(reg); }
function vfpr_i(index: number) { return ast.vfpr_i(index); }
function immBool(value: boolean) { return ast.raw(value ? 'true' : 'false'); }
function imm32(value: number) { return ast.imm32(value); }
function imm_f(value: number) { return ast.imm_f(value); }
function u_imm32(value: number) { return ast.u_imm32(value); }
function unop(op: string, right: ANodeExpr) { return ast.unop(op, right); }
function binop(left: ANodeExpr, op: string, right: ANodeExpr) { return ast.binop(left, op, right); }
function binop_i(left: ANodeExpr, op: string, right: number) { return ast.binop_i(left, op, right); }
function _if(cond: ANodeExpr, codeTrue: ANodeStm, codeFalse?: ANodeStm) { return ast._if(cond, codeTrue, codeFalse); }
function call(name: string, exprList: ANodeExpr[]) { return ast.call(name, exprList); }
function call_stm(name: string, exprList: ANodeExpr[]) { return stm(ast.call(name, exprList)); }
function stm(expr: ANodeExpr) { return ast.stm(expr); }
function stms(stms: ANodeStm[]) { return ast.stms(stms); }
function pc() { return ast.pc(); }
function lo() { return ast.lo(); }
function hi() { return ast.hi(); }
function ic() { return ast.ic(); }
function branchflag() { return ast.branchflag(); }
function branchpc() { return ast.branchpc(); }
function assign(ref: ANodeExprLValue, value: ANodeExpr) { return ast.assign(ref, value); }
function assign_stm(ref: ANodeExprLValue, value: ANodeExpr) { return stm(ast.assign(ref, value)); }
function i_simm16(i: Instruction) { return imm32(i.imm16); }
function i_uimm16(i: Instruction) { return u_imm32(i.u_imm16); }
function rs_imm16(i: Instruction) { return binop(binop(gpr(i.rs), '+', imm32(i.imm16)), '|', imm32(0)); }
// Keep the original address for VRAM, aliases, MMIO and the accurate data cache.
const ramWord = ast.raw(`s32[(${guestMemoryBase} + wordAddress) >>> 2]`);
function directWord(i: Instruction) {
    return ast.raw(`(wordAddress = ${rs_imm16(i).toJs()}) >= ${Memory.MAIN_OFFSET} && wordAddress < memory.directRamEnd`);
}
function loadWord(i: Instruction) {
    return ast.raw(`(${directWord(i).toJs()} ? ${ramWord.toJs()} : memory.${MemoryFields.lw}(wordAddress))`);
}
function storeWord(i: Instruction, value: ANodeExpr) {
    return _if(directWord(i), assign_stm(ramWord, value), call_stm(`memory.${MemoryFields.sw}`, [ast.raw('wordAddress'), value]));
}
function cast_uint(expr: ANodeExpr) { return binop(expr, '>>>', ast.imm32(0)); }

class VMatRegClass {
	constructor(private reg: number) {
	}

	_setMatrix(generator: (column: number, row: number) => ANodeExpr) {
		// @TODO
        const array = <ANodeExpr[]>[];
        for (let column = 0; column < 4; column++) {
			for (let row = 0; row < 4; row++) {
				array.push(generator(column, row));
			}
		}

		return stm(ast.call(`state.${CpuStateFields.vfpuSetMatrix}`, <ANodeExpr[]>[imm32(this.reg), ast.array(array)]));
	}

	setMatrix(generator: (column: number, row: number) => ANodeExpr) {
		return stms([
			this._setMatrix(generator),
			stm(ast.debugger('wip vfpu'))
		]);
	}

	setMatrixDebug(generator: (column: number, row: number) => ANodeExpr) {
		return stms([
			this._setMatrix(generator),
			stm(ast.debugger('wip vfpu'))
		]);
	}
}

class VVecRegClass {
	constructor(private reg: number, size:VectorSize) {
	}

	private _setVector(generator: (index: number) => ANodeExpr) {
		// @TODO
        const array = <ANodeExpr[]>[];
        const statements: ANodeExpr[] = [];
        const regs = getVectorRegs(this.reg, VectorSize.Quad);

        statements.push(stm(ast.call(`state.${CpuStateFields.vfpuStore}`, [
			ast.array(regs.map(item => imm32(item))),
			ast.array([0, 1, 2, 3].map(index => generator(index)))
		])));

		return stms(statements);
	}

	setVector(generator: (index: number) => ANodeExpr) {
		return stms([
			this._setVector(generator),
			stm(ast.debugger('wip vfpu'))
		]);
	}

}


function VMatReg(index: number) {
	return new VMatRegClass(index);
}

function VVecReg(index: number, size:VectorSize) {
	return new VVecRegClass(index, size);
}

function readVector_f(vectorReg: number, N: VectorSize) {
	return getVectorRegs(vectorReg, N).map(index => vfpr(index));
}

function readVector_i(vectorReg: number, N: VectorSize) {
	return getVectorRegs(vectorReg, N).map(index => vfpr_i(index));
}

function readVector_type(vectorReg: number, N: VectorSize, type: string) {
	return (type == 'float') ? readVector_f(vectorReg, N) : readVector_i(vectorReg, N);
}

function address_RS_IMM14(i: Instruction, offset: number = 0) {
	return binop(gpr(i.rs), '+', imm32(i.IMM14 * 4 + offset));
}

function setVector(leftList: number[], generator: (index: number) => ANodeExpr) {
	return call_stm(`state.${CpuStateFields.vfpuStore}`, [
		ast.array(leftList.map(item => imm32(item))),
		ast.array(ArrayUtils.range(0, leftList.length).map(index => generator(index)))
	]);
}

/*
private AstNodeExpr Address_RS_IMM14(int Offset = 0)
{
return ast.Cast<uint>(ast.Binary(ast.GPR_s(RS), "+", Instruction.IMM14 * 4 + Offset), false);
}
*/

class VfpuPrefixes {
	static transformRead(n: number, info: number, values: ANodeExpr[], floatBits = false) {
        const sourceIndex = (info >> (0 + n * 2)) & 3;
        const sourceAbsolute = (info >> (8 + n * 1)) & 1;
        const sourceConstant = (info >> (12 + n * 1)) & 1;
        const sourceNegate = (info >> (16 + n * 1)) & 1;

        let value: ANodeExpr;
        if (sourceConstant) {
            const constant = vfpuPrefixConstant(sourceIndex, sourceAbsolute);
            if (floatBits) return imm32(MathFloat.reinterpretFloatAsInt(sourceNegate ? -constant : constant));
            value = imm_f(constant);
        } else {
            if (!floatBits && sourceIndex >= values.length) return imm_f(0);
            value = values[sourceIndex] ?? imm32(0);
            if (sourceAbsolute) value = floatBits ? binop_i(value, '&', 0x7fffffff) : call('Math.abs', [value]);
        }

		if (sourceNegate) value = floatBits ? binop_i(value, '^', -0x80000000) : call('MathFloat.neg', [value]);
		return value;
	}

	static transformStore(n: number, info: number, left: ANodeExprLValue, value: ANodeExpr) {
        const destinationSaturation = (info >> (0 + n * 2)) & 3;
        const destinationMask = (info >> (8 + n * 1)) & 1;
        if (destinationMask) {
			return ast.stm(); // Masked. No write value.
		} else {
			let v = value;
			switch (destinationSaturation) {
				case 1: v = call('MathFloat.sat0', [v]); break;
				case 3: v = call('MathFloat.sat1', [v]); break;
				default: break;
			}
			return assign_stm(left, v);
		}
	}
}

class PrefixPrediction {
	static DEFAULT_LOAD_VALUE = 0xDC0000E4;
	static DEFAULT_STORE_VALUE = 0x00000000;

	constructor(private default_value: number) {
	}

	known = true;
	value = this.default_value;

	reset() {
		this.set(this.default_value);
		//this.setUnknown();
	}

	eat() {
		this.set(this.default_value);
	}

	set(value: number) {
		this.known = true;
		this.value = value;
	}

	setUnknown() {
		this.known = false;
		this.value = this.default_value;
	}
}

export class BranchFlagStm extends ANodeStm {
	constructor(public cond:ANodeExpr, public pc:number) {
		super();
	}
	
	toJs() {
		//return `BRANCHFLAG = ${this.cond.toJs()}; BRANCHPC = ${addressToHex(this.pc)};`;
		return `BRANCHFLAG = ${this.cond.toJs()};`;
	}
}
		
export class InstructionAst {
	constructor() {
	}

	private _vpfxs = new PrefixPrediction(PrefixPrediction.DEFAULT_LOAD_VALUE);
	private _vpfxt = new PrefixPrediction(PrefixPrediction.DEFAULT_LOAD_VALUE);
	private _vpfxd = new PrefixPrediction(PrefixPrediction.DEFAULT_STORE_VALUE);
	private enableStaticPrefixVfpuOptimization = true;
	//private enableStaticPrefixVfpuOptimization = false;

	reset() {
		this._vpfxs.reset();
		this._vpfxt.reset();
		this._vpfxd.reset();
	}

    forgetPrefixes() {
        this._vpfxs.setUnknown();
        this._vpfxt.setUnknown();
        this._vpfxd.setUnknown();
    }

	eatPrefixes() {
		this._vpfxs.eat();
		this._vpfxt.eat();
		this._vpfxd.eat();
	}

	lui(i: Instruction) { return assignGpr(i.rt, u_imm32(i.imm16 << 16)); }

	private _vset1(i: Instruction, generate: (index: number) => ANodeExpr, destSize: number = 0, destType = 'float') {
        const st: ANodeExpr[] = [];
        this._vset_storeVD(st, i, destType, destSize, (index: number) => generate(index));
		return stms(st);
	}

	private _vset2(i: Instruction, generate: (index: number, src: ANodeExprLValue[]) => ANodeExpr, destSize: number = 0, srcSize: number = 0, destType = 'float', srcType = 'float') {
        const st: ANodeExpr[] = [];
        const src = this._vset_readVS(st, i, srcType, srcSize);
        this._vset_storeVD(st, i, destType, destSize, (index: number) => generate(index, src));
		return stms(st);
	}

	private _vset3(i: Instruction, generate: (index: number, src: ANodeExprLValue[], target: ANodeExprLValue[]) => ANodeExpr, destSize = 0, srcSize = 0, targetSize = 0, destType = 'float', srcType = 'float', targetType = 'float') {
        const st: ANodeExpr[] = [];
        const src = this._vset_readVS(st, i, srcType, srcSize);
        const target = this._vset_readVT(st, i, targetType, targetSize);
        this._vset_storeVD(st, i, destType, destSize, (index: number) => generate(index, src, target));
		return stms(st);
	}

	private _vset_readVS(st: ANodeStm[], i: Instruction, type: string, size: number) {
		return this._vset_readVSVT(st, i, type, size, 'vs');
	}

	private _vset_readVT(st: ANodeStm[], i: Instruction, type: string, size: number) {
		return this._vset_readVSVT(st, i, type, size, 'vt');
	}

	private _vset_readVSVT(st: ANodeStm[], i: Instruction, type: string, size: number, name: string) {
		if (size <= 0) size = i.ONE_TWO;
        const regs = readVector_type((name == 'vs') ? i.VS : i.VT, size, type);
        const prefix = (name == 'vs') ? this._vpfxs : this._vpfxt;
        if (this.enableStaticPrefixVfpuOptimization && prefix.known) {
            const out: ANodeExprLValue[] = [];
            for (let n = 0; n < size; n++) {
                const vname = ((name == 'vs') ? 's' : 't') + n;
                out.push(ast.raw(vname));
				st.push(ast.allocVar(vname, VfpuPrefixes.transformRead(n, prefix.value, regs)));
			}
			//if (prefix.value != PrefixPrediction.DEFAULT_LOAD_VALUE) st.push(ast.debugger());
			return out;
		} else {
			st.push(call_stm(((name == 'vs') ? `state.${CpuStateFields.loadVs_prefixed}` : `state.${CpuStateFields.loadVt_prefixed}`), [ast.array(regs)]));
		}
		return xrange(0, size).map(index => (name == 'vs') ? ast.vector_vs(index) : ast.vector_vt(index));
	}

	private _vset_storeVD(st: ANodeStm[], i: Instruction, type:string, size: number, generate: (index: number) => ANodeExpr) {
		if (size <= 0) size = i.ONE_TWO;
        const dest_regs = getVectorRegs(i.VD, size);
        if (this.enableStaticPrefixVfpuOptimization && this._vpfxd.known) {
			for (let n = 0; n < size; n++) {
                const dest_reg = dest_regs[n];
                st.push(VfpuPrefixes.transformStore(n, this._vpfxd.value, (type == 'float') ? vfpr(dest_reg) : vfpr_i(dest_reg), generate(n)));
			}
		} else {
			st.push(call_stm((type == 'float') ? `state.${CpuStateFields.storeVd_prefixed}` : `state.${CpuStateFields.storeVd_prefixed_i}`, [
				ast.arrayNumbers(dest_regs),
				ast.array(xrange(0, size).map(n => generate(n))),
			]));
		}
		
		st.push(call_stm(`state.${CpuStateFields.eatPrefixes}`, []));
		//st.push(ast.debugger());
		this.eatPrefixes();
	}

	// Prefixes
	vpfxs(i: Instruction) {
		this._vpfxs.set(i.IDATA);
		return stms([
			call_stm(`state.${CpuStateFields.setVpfxs}`, [imm32(i.IDATA)]),
			//ast.debugger(),
		]);
	}
	vpfxt(i: Instruction) {
		this._vpfxt.set(i.IDATA);
		return stms([
			call_stm(`state.${CpuStateFields.setVpfxt}`, [imm32(i.IDATA)]),
			//ast.debugger(),
		]);
	}
	vpfxd(i: Instruction) {
		this._vpfxd.set(i.IDATA);
		return stms([
			call_stm(`state.${CpuStateFields.setVpfxd}`, [imm32(i.IDATA)]),
			//ast.debugger(),
		]);
	}

	// Memory read/write

	"lv.s"(i: Instruction) { return assign_stm(vfpr_i(i.VT5_2), call(`memory.${MemoryFields.lw}`, [address_RS_IMM14(i, 0)])); }
	"sv.s"(i: Instruction) { return call_stm(`memory.${MemoryFields.sw}`, [address_RS_IMM14(i, 0), vfpr_i(i.VT5_2)]); }

	"lv.q"(i: Instruction) {
        const registers = getVectorRegs(i.VT5_1, VectorSize.Quad);
        return call_stm(`memory.${MemoryFields.loadQuad}`, [address_RS_IMM14(i), ast.raw('vfpr_i'),
            ...registers.map(imm32)]);
    }
	"lvl.q"(i: Instruction) { return call_stm(`state.${CpuStateFields.lvl_q}`, [address_RS_IMM14(i, 0), imm32(i.VT5_1)]); }
	"lvr.q"(i: Instruction) { return call_stm(`state.${CpuStateFields.lvr_q}`, [address_RS_IMM14(i, 0), imm32(i.VT5_1)]); }
	"sv.q"(i: Instruction) { return call_stm(`memory.${MemoryFields.storeQuad}`, [address_RS_IMM14(i), ...readVector_i(i.VT5_1, VectorSize.Quad)]); }
	"svl.q"(i: Instruction) { return call_stm(`state.${CpuStateFields.svl_q}`, [address_RS_IMM14(i, 0), imm32(i.VT5_1)]); }
	"svr.q"(i: Instruction) { return call_stm(`state.${CpuStateFields.svr_q}`, [address_RS_IMM14(i, 0), imm32(i.VT5_1)]); }

	private vfpuImmediate(i: Instruction, bits: number) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuWriteImmediate}`, [imm32(i.VT), imm32(bits)]);
	}

	viim(i: Instruction) { return this.vfpuImmediate(i, MathFloat.reinterpretFloatAsInt(i.imm16)); }
	vfim(i: Instruction) { return this.vfpuImmediate(i, vfpuHalfToFloatBits(i.u_imm16)); }
	vcst(i: Instruction) {
        if (this._vpfxd.known) return this._vset1(i, () => imm_f(VfpuConstants[i.IMM5]?.value ?? 0));
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuConstant}`, [imm32(i.VD), imm32(i.ONE_TWO), imm32(i.IMM5)]);
    }
	vhdp(i: Instruction) { return this.vfpuDot(i, true); }

	private initVfpuMatrix(i: Instruction, diagonal: number, offDiagonal: number) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.initVfpuMatrix}`, [imm32(i.VD), imm32(i.ONE_TWO), imm32(diagonal), imm32(offDiagonal)]);
	}
	vmidt(i: Instruction) { return this.initVfpuMatrix(i, 0x3f800000, 0); }
	vmzero(i: Instruction) { return this.initVfpuMatrix(i, 0, 0); }
	vmone(i: Instruction) { return this.initVfpuMatrix(i, 0x3f800000, 0x3f800000); }

	private vfpuTransformVector(i: Instruction, size: VectorSize) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuTransformVector}`,
			[imm32(i.VD), imm32(i.VS), imm32(i.VT), imm32(size), imm32(i.ONE_TWO)]);
	}
	vtfm2(i: Instruction) { return this.vfpuTransformVector(i, VectorSize.Pair); }
	vtfm3(i: Instruction) { return this.vfpuTransformVector(i, VectorSize.Triple); }
	vtfm4(i: Instruction) { return this.vfpuTransformVector(i, VectorSize.Quad); }

	vmscl(i: Instruction) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuMatrixScale}`, [imm32(i.VD), imm32(i.VS), imm32(i.VT), imm32(i.ONE_TWO)]);
	}

    private initVfpuVector(i: Instruction, constants: number) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.initVfpuVector}`, [imm32(i.VD), imm32(i.ONE_TWO), imm32(constants)]);
    }

	vzero(i: Instruction) { return this.initVfpuVector(i, 0); }
	vone(i: Instruction) { return this.initVfpuVector(i, 0x55); }

	vmov(i: Instruction) {
        const source = this._vpfxs.known ? this._vpfxs.value : 0xe4;
        const destination = this._vpfxd.known ? this._vpfxd.value : 0;
        const guards: ANodeExpr[] = [];
        if (!this._vpfxs.known) guards.push(ast.raw(`state.vfprc[${VFPU_CTRL.SPREFIX}] === 0xe4`));
        if (!this._vpfxd.known) guards.push(ast.raw(`state.vfprc[${VFPU_CTRL.DPREFIX}] === 0`));

        this.eatPrefixes();
        const fallback = call_stm(`state.${CpuStateFields.vfpuMove}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO)]);
        if (destination & 0x55) return fallback;

        const input = readVector_i(i.VS, i.ONE_TWO), output = getVectorRegs(i.VD, i.ONE_TWO);
        const reads: ANodeStm[] = [], writes: ANodeStm[] = [];
        for (let lane = 0; lane < output.length; lane++) {
            const temporary = `moveLane${lane}`;
            const bits = ast.raw(temporary);
            reads.push(ast.allocVar(temporary, VfpuPrefixes.transformRead(lane, source, input, true)));
            // An invalid short-vector swizzle writes signed zero without replacing the source latch.
            if ((source & (1 << (12 + lane))) || ((source >>> (lane * 2)) & 3) < input.length) {
                writes.push(assign_stm(ast.raw(`state.${CpuStateFields.vfpuSourceLatch}[${lane}]`), bits));
            }
            if (!(destination & (1 << (8 + lane)))) writes.push(assign_stm(vfpr_i(output[lane]), bits));
        }
        const direct = stms([...reads, ...writes, _if(ast.raw('state.hasVfpuPrefix'),
            call_stm(`state.${CpuStateFields.eatPrefixes}`, []))]);
        if (!guards.length) return direct;
        return _if(guards.length === 1 ? guards[0] : binop(guards[0], '&&', guards[1]), direct, fallback);
    }
	vrcp(i: Instruction) { return this.vfpuUnaryMath(i, VfpuMathOperation.Reciprocal); }
	vmul(i: Instruction) { return this.vfpuArithmetic(i, '*'); }

    private vfpuButterfly(i: Instruction, wide: boolean) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuButterfly}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO), immBool(wide)]);
    }

    vbfy1(i: Instruction) { return this.vfpuButterfly(i, false); }
    vbfy2(i: Instruction) { return this.vfpuButterfly(i, true); }

    vsocp(i: Instruction) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuSaturatedComplement}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO)]);
    }

    private vfpuSortPairs(i: Instruction, reverse: boolean, outer: boolean) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuSortPairs}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO), immBool(reverse), immBool(outer)]);
    }

    vsrt1(i: Instruction) { return this.vfpuSortPairs(i, false, false); }
    vsrt2(i: Instruction) { return this.vfpuSortPairs(i, false, true); }
    vsrt3(i: Instruction) { return this.vfpuSortPairs(i, true, false); }
    vsrt4(i: Instruction) { return this.vfpuSortPairs(i, true, true); }

    vrnds(i: Instruction) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.seedVfpuRandom}`, [imm32(i.VS)]);
    }

    private generateVfpuRandom(i: Instruction, exponent: number) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.generateVfpuRandom}`, [imm32(i.VD), imm32(i.ONE_TWO), imm32(exponent)]);
    }

    vrndi(i: Instruction) { return this.generateVfpuRandom(i, 0); }
    vrndf1(i: Instruction) { return this.generateVfpuRandom(i, 0x3f800000); }
    vrndf2(i: Instruction) { return this.generateVfpuRandom(i, 0x40000000); }

	vnop(i: Instruction) { return ast.stm(); }
	vsync(i: Instruction) { return ast.stm(); }
	vflush(i: Instruction) { return ast.stm(); }

    private vfpuSum(i: Instruction, average: boolean) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuSum}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO), immBool(average)]);
    }

    vfad(i: Instruction) { return this.vfpuSum(i, false); }
    vavg(i: Instruction) { return this.vfpuSum(i, true); }

	vidt(i: Instruction) {
		return this.initVfpuVector(i, vfpuIdentityMask(i.VD, i.ONE_TWO));
	}

	"vcrs.t"(i: Instruction) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuHalfCross}`, [imm32(i.VD), imm32(i.VS), imm32(i.VT)]);
	}
    private vfpuCross(i: Instruction) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuCross}`, [imm32(i.VD), imm32(i.VS), imm32(i.VT), imm32(i.ONE_TWO)]);
    }
    "vcrsp.s"(i: Instruction) { return this.vfpuCross(i); }
    "vcrsp.p"(i: Instruction) { return this.vfpuCross(i); }
    "vcrsp.t"(i: Instruction) { return this.vfpuCross(i); }

    private vfpuPackedConvert(i: Instruction) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuPackedConvert}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO), imm32((i.IDATA >>> 16) & 31)]);
    }

    vf2h(i: Instruction) { return this.vfpuPackedConvert(i); }
    vh2f(i: Instruction) { return this.vfpuPackedConvert(i); }
    vuc2i(i: Instruction) { return this.vfpuPackedConvert(i); }
    vc2i(i: Instruction) { return this.vfpuPackedConvert(i); }
    vus2i(i: Instruction) { return this.vfpuPackedConvert(i); }
    vs2i(i: Instruction) { return this.vfpuPackedConvert(i); }
    vi2uc(i: Instruction) { return this.vfpuPackedConvert(i); }
    vi2c(i: Instruction) { return this.vfpuPackedConvert(i); }
    vi2us(i: Instruction) { return this.vfpuPackedConvert(i); }
    vi2s(i: Instruction) { return this.vfpuPackedConvert(i); }

    private vfpuScaledConvert(i: Instruction, rounding: number) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuScaledConvert}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO), imm32(i.IMM5), imm32(rounding)]);
    }

    vi2f(i: Instruction) { return this.vfpuScaledConvert(i, -1); }
    vf2in(i: Instruction) { return this.vfpuScaledConvert(i, 0); }
    vf2iz(i: Instruction) { return this.vfpuScaledConvert(i, 1); }
    vf2iu(i: Instruction) { return this.vfpuScaledConvert(i, 2); }
    vf2id(i: Instruction) { return this.vfpuScaledConvert(i, 3); }

	vdet(i: Instruction) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuDeterminant}`, [imm32(i.VD), imm32(i.VS), imm32(i.VT), imm32(i.ONE_TWO)]);
	}

	vqmul(i: Instruction) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuQuaternionMultiply}`, [imm32(i.VD), imm32(i.VS), imm32(i.VT)]);
	}

	private vfpuSetCompare(i: Instruction, operation: VfpuCompareOperation) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuSetCompare}`, [imm32(i.VD), imm32(i.VS), imm32(i.VT), imm32(i.ONE_TWO), imm32(operation)]);
	}
	vslt(i: Instruction) { return this.vfpuSetCompare(i, VfpuCompareOperation.LessThan); }
	vsle(i: Instruction) { return this._vset3(i, (i, s, t) => call(`MathFloat.vsle`, [s[i], t[i]])); }
	vsge(i: Instruction) { return this.vfpuSetCompare(i, VfpuCompareOperation.GreaterOrEqual); }
	vsgt(i: Instruction) { return this._vset3(i, (i, s, t) => call(`MathFloat.vsgt`, [s[i], t[i]])); }
	vscmp(i: Instruction) { return this.vfpuSetCompare(i, VfpuCompareOperation.ThreeWay); }

	private _bvtf(i: Instruction, cond: boolean) {
        let branchExpr: ANodeExpr = call(`state.${CpuStateFields.getVfrCc}`, [imm32(i.IMM3), imm32(i.PC)]);
        if (!cond) branchExpr = unop("!", branchExpr);
		return this._branch(i, branchExpr);
	}
	
	bvf(i: Instruction) { return this._bvtf(i, false); }
	bvt(i: Instruction) { return this._bvtf(i, true); }

	bvfl(i: Instruction) { return this.bvf(i); }
	bvtl(i: Instruction) { return this.bvt(i); }

	mtv(i: Instruction) { return assign_stm(vfpr_i(i.VD), gpr(i.rt)); }
	mfv(i: Instruction) { return assignGpr(i.rt, vfpr_i(i.VD)); }

	private writeVfpuControl(index: number, value: ANodeExpr, cpuPc?: number) {
		switch (index) {
			case 0: this._vpfxs.setUnknown(); break;
			case 1: this._vpfxt.setUnknown(); break;
			case 2: this._vpfxd.setUnknown(); break;
		}
		const args = [imm32(index), value];
		if (cpuPc !== undefined) args.push(imm32(cpuPc));
		return call_stm(`state.${CpuStateFields.writeVfpuControl}`, args);
	}

    mtvc(i: Instruction) { return this.writeVfpuControl(i.IMM7, gpr(i.rt), i.PC); }
    vmtvc(i: Instruction) { return this.writeVfpuControl(i.IMM7, vfpr_i(i.VS)); }

	mfvc(i: Instruction) {
		if (i.IMM7 >= VFPU_CTRL.MAX) return ast.stm();
        return assignGpr(i.rt, call(`state.${CpuStateFields.readVfpuControl}`, [imm32(i.IMM7), imm32(i.PC)]));
	}

    vmfvc(i: Instruction) {
        return assign_stm(vfpr_i(i.VD), call(`state.${CpuStateFields.readVfpuControl}`, [imm32((i.IDATA >>> 8) & 127)]));
    }

	private _vcmovtf(i: Instruction, True: boolean) {
        const result = call_stm(`state.${CpuStateFields.vcmovtf}`, [
            imm32(i.VCMOV_CC),
            immBool(True),
            imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO),
        ]);
        this.eatPrefixes();
		return result;
	}

	vcmovt(i: Instruction) { return this._vcmovtf(i, true); }
	vcmovf(i: Instruction) { return this._vcmovtf(i, false); }

    vcmp(i: Instruction) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuCompareRegisters}`, [
            imm32(i.IMM4), imm32(i.VS), imm32(i.VT), imm32(i.ONE_TWO), imm32(i.PC),
        ]);
    }

	vsbz(i: Instruction) { return this.vfpuExponent(i, VfpuExponentOperation.Vsbz); }
	vlgb(i: Instruction) { return this.vfpuExponent(i, VfpuExponentOperation.Vlgb); }
	vsbn(i: Instruction) { return this.vfpuExponent(i, VfpuExponentOperation.Vsbn, i.VT); }
	vwbn(i: Instruction) { return this.vfpuExponent(i, VfpuExponentOperation.Vwbn, (i.IDATA >>> 16) & 255); }

	private vfpuExponent(i: Instruction, operation: VfpuExponentOperation, operand = 0) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuExponent}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO), imm32(operation), imm32(operand)]);
	}

	vabs(i: Instruction) { return this.vfpuSign(i, false); }
	vocp(i: Instruction) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuComplement}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO)]);
	}
	vneg(i: Instruction) { return this.vfpuSign(i, true); }
	vsgn(i: Instruction) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuSignum}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO)]);
	}
	vsat0(i: Instruction) { return this.vfpuSaturate(i, false); }
	vsat1(i: Instruction) { return this.vfpuSaturate(i, true); }
	vrsq(i: Instruction) { return this.vfpuUnaryMath(i, VfpuMathOperation.ReciprocalSqrt); }
	vsin(i: Instruction) { return this.vfpuUnaryMath(i, VfpuMathOperation.Sine); }
	vcos(i: Instruction) { return this.vfpuUnaryMath(i, VfpuMathOperation.Cosine); }
	vexp2(i: Instruction) { return this.vfpuUnaryMath(i, VfpuMathOperation.Exp2); }
	vrexp2(i: Instruction) { return this.vfpuUnaryMath(i, VfpuMathOperation.ReciprocalExp2); }
	vlog2(i: Instruction) { return this.vfpuUnaryMath(i, VfpuMathOperation.Log2); }
	vsqrt(i: Instruction) { return this.vfpuUnaryMath(i, VfpuMathOperation.Sqrt); }
	vasin(i: Instruction) { return this.vfpuUnaryMath(i, VfpuMathOperation.ArcSine); }
	vnsin(i: Instruction) { return this.vfpuUnaryMath(i, VfpuMathOperation.NegativeSine); }
	vnrcp(i: Instruction) { return this.vfpuUnaryMath(i, VfpuMathOperation.NegativeReciprocal); }

	private vfpuSign(i: Instruction, negate: boolean) {
        const source = this._vpfxs.known ? this._vpfxs.value : 0xe4;
        const destination = this._vpfxd.known ? this._vpfxd.value : 0;
        const guards: ANodeExpr[] = [];
        if (!this._vpfxs.known) guards.push(ast.raw(`state.vfprc[${VFPU_CTRL.SPREFIX}] === 0xe4`));
        if (!this._vpfxd.known) guards.push(ast.raw(`state.vfprc[${VFPU_CTRL.DPREFIX}] === 0`));

		this.eatPrefixes();
        const fallback = call_stm(`state.${CpuStateFields.vfpuSign}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO), immBool(negate)]);
        if (destination & 0x55) return fallback;

        const input = readVector_i(i.VS, i.ONE_TWO), output = getVectorRegs(i.VD, i.ONE_TWO);
        const reads: ANodeStm[] = [], writes: ANodeStm[] = [];
        const prefix = source | (negate ? 0xf0000 : 0xf00);
        for (let lane = 0; lane < output.length; lane++) {
            if (destination & (1 << (8 + lane))) continue;
            const temporary = `signLane${lane}`;
            reads.push(ast.allocVar(temporary, VfpuPrefixes.transformRead(lane, prefix, input, true)));
            writes.push(assign_stm(vfpr_i(output[lane]), ast.raw(temporary)));
        }
        // All reads precede all writes since the vector encodings can alias.
        const direct = stms([...reads, ...writes, _if(ast.raw('state.hasVfpuPrefix'),
            call_stm(`state.${CpuStateFields.eatPrefixes}`, []))]);
        if (!guards.length) return direct;
        const condition = guards.length === 1 ? guards[0] : binop(guards[0], '&&', guards[1]);
        return _if(condition, direct, fallback);
	}

	private vfpuSaturate(i: Instruction, signed: boolean) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuSaturate}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO), immBool(signed)]);
	}

	private vfpuUnaryMath(i: Instruction, operation: VfpuMathOperation) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuUnaryMath}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO), imm32(operation)]);
	}

	private vfpuMinMax(i: Instruction, maximum: boolean) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuMinMax}`, [imm32(i.VD), imm32(i.VS), imm32(i.VT), imm32(i.ONE_TWO), immBool(maximum)]);
	}

	vmin(i: Instruction) { return this.vfpuMinMax(i, false); }
	vmax(i: Instruction) { return this.vfpuMinMax(i, true); }
	vdiv(i: Instruction) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuDivide}`, [imm32(i.VD), imm32(i.VS), imm32(i.VT), imm32(i.ONE_TWO)]);
	}
    private vfpuArithmetic(i: Instruction, operator: '+' | '-' | '*', scalar = false) {
        const source = this._vpfxs.known ? this._vpfxs.value & 0xfffff : 0xe4;
        const target = this._vpfxt.known ? this._vpfxt.value & 0xfffff : 0xe4;
        const destination = this._vpfxd.known ? this._vpfxd.value & 0xfff : 0;
        const guards = ["state.config.vfpuPrecision === 'fast'"];
        if (!this._vpfxs.known) guards.push(`state.vfprc[${VFPU_CTRL.SPREFIX}] === 0xe4`);
        if (!this._vpfxt.known) guards.push(`state.vfprc[${VFPU_CTRL.TPREFIX}] === 0xe4`);
        if (!this._vpfxd.known) guards.push(`state.vfprc[${VFPU_CTRL.DPREFIX}] === 0`);

        this.eatPrefixes();
        const multiply = operator === '*';
        const method = multiply ? CpuStateFields.vfpuMultiply : CpuStateFields.vfpuAddSubtract;
        const size = i.ONE_TWO;
        const fallback = call_stm(`state.${method}`,
            [imm32(i.VD), imm32(i.VS), imm32(i.VT), imm32(size), immBool(multiply ? scalar : operator === '-')]);
        if (((source | target) & 0xfff00) || (destination & 0x55)) return fallback;

        const left = getVectorRegs(i.VS, size), right = getVectorRegs(i.VT, scalar ? VectorSize.Single : size);
        const output = getVectorRegs(i.VD, size);
        const minNormal = 2 ** -126;
        const inputs = new Set<number>();
        const reads: ANodeStm[] = [], calculations: ANodeStm[] = [], writes: ANodeStm[] = [];
        const validResults: string[] = [];
        const read = (register: number) => {
            const name = `vfpuOperand${register}`;
            if (!inputs.has(register)) {
                inputs.add(register);
                reads.push(ast.raw(`var ${name} = vfpr[${register}]; if (Math.abs(${name}) < ${minNormal}) ${name} *= 0;`));
            }
            return name;
        };
        for (let lane = 0; lane < size; lane++) {
            if (destination & (1 << (8 + lane))) continue;
            const a = left[(source >>> (2 * lane)) & 3], b = right[scalar ? 0 : (target >>> (2 * lane)) & 3];
            if (a === undefined || b === undefined) return fallback;
            const result = `vfpuResult${lane}`;
            calculations.push(ast.raw(`var ${result} = ${read(a)} ${operator} ${read(b)};`));
            validResults.push(`${result} === ${result}`);
            // Flush before the typed array rounds to single precision, preserving the sign of zero.
            writes.push(ast.raw(`vfpr[${output[lane]}] = Math.abs(${result}) < ${minNormal} ? ${result} * 0 : ${result};`));
        }
        writes.push(_if(ast.raw('state.hasVfpuPrefix'), call_stm(`state.${CpuStateFields.eatPrefixes}`, [])));
        // All inputs remain intact for the precise NaN path and for overlapping register vectors.
        const direct = validResults.length ?
            stms([...reads, ...calculations, _if(ast.raw(validResults.join(' && ')), stms(writes), fallback)]) : stms(writes);
        return _if(ast.raw(guards.join(' && ')), direct, fallback);
    }

	vadd(i: Instruction) { return this.vfpuArithmetic(i, '+'); }
	vsub(i: Instruction) { return this.vfpuArithmetic(i, '-'); }
	vscl(i: Instruction) { return this.vfpuArithmetic(i, '*', true); }
    private vfpuDot(i: Instruction, homogeneous: boolean) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuDot}`, [imm32(i.VD), imm32(i.VS), imm32(i.VT), imm32(i.ONE_TWO), immBool(homogeneous)]);
    }

    vdot(i: Instruction) { return this.vfpuDot(i, false); }
	vrot(i: Instruction) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuRotate}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO), imm32(i.IMM5)]);
	}
	vmmov(i: Instruction) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuMatrixMove}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO)]);
	}

	vmmul(i: Instruction) {
		this.eatPrefixes();
		return call_stm(`state.${CpuStateFields.vfpuMatrixMultiply}`, [imm32(i.VD), imm32(i.VS), imm32(i.VT), imm32(i.ONE_TWO)]);
	}

	'vt4444.q'(i: Instruction) { return this.vfpuPackColors(i); }
	'vt5551.q'(i: Instruction) { return this.vfpuPackColors(i); }
	'vt5650.q'(i: Instruction) { return this.vfpuPackColors(i); }

	private vfpuPackColors(i: Instruction) {
        this.eatPrefixes();
        return call_stm(`state.${CpuStateFields.vfpuPackColors}`, [imm32(i.VD), imm32(i.VS), imm32(i.ONE_TWO), imm32((i.IDATA >>> 16) & 3)]);
	}

	// CPU
	add(i: Instruction) { return this.addu(i); }
	addu(i: Instruction) { return assignGpr(i.rd, binop(gpr(i.rs), '+', gpr(i.rt))); }
	addi(i: Instruction) { return this.addiu(i); }
	addiu(i: Instruction) { return assignGpr(i.rt, binop(gpr(i.rs), '+', imm32(i.imm16))); }

	sub(i: Instruction) { return this.subu(i); }
	subu(i: Instruction) { return assignGpr(i.rd, binop(gpr(i.rs), '-', gpr(i.rt))); }

	sll(i: Instruction) { return assignGpr(i.rd, binop(gpr(i.rt), '<<', imm32(i.pos))); }
	sra(i: Instruction) { return assignGpr(i.rd, binop(gpr(i.rt), '>>', imm32(i.pos))); }
	srl(i: Instruction) { return assignGpr(i.rd, binop(gpr(i.rt), '>>>', imm32(i.pos))); }
	rotr(i: Instruction) { return assignGpr(i.rd, call('BitUtils.rotr', [gpr(i.rt), imm32(i.pos)])); }

	sllv(i: Instruction) { return assignGpr(i.rd, binop(gpr(i.rt), '<<', binop(gpr(i.rs), '&', imm32(31)))); }
	srav(i: Instruction) { return assignGpr(i.rd, binop(gpr(i.rt), '>>', binop(gpr(i.rs), '&', imm32(31)))); }
	srlv(i: Instruction) { return assignGpr(i.rd, binop(gpr(i.rt), '>>>', binop(gpr(i.rs), '&', imm32(31)))); }
	//srlv(i: Instruction) { return assignGpr(i.rd, call('BitUtils.srl', [gpr(i.rt), gpr(i.rs)])); }
	rotrv(i: Instruction) { return assignGpr(i.rd, call('BitUtils.rotr', [gpr(i.rt), gpr(i.rs)])); }

	bitrev(i: Instruction) { return assignGpr(i.rd, call('BitUtils.bitrev32', [gpr(i.rt)])); }

	and(i: Instruction) { return assignGpr(i.rd, binop(gpr(i.rs), '&', gpr(i.rt))); }
	or(i: Instruction) { return assignGpr(i.rd, binop(gpr(i.rs), '|', gpr(i.rt))); }
	xor(i: Instruction) { return assignGpr(i.rd, binop(gpr(i.rs), '^', gpr(i.rt))); }
	nor(i: Instruction) { return assignGpr(i.rd, unop('~', binop(gpr(i.rs), '|', gpr(i.rt)))); }

	andi(i: Instruction) { return assignGpr(i.rt, binop(gpr(i.rs), '&', u_imm32(i.u_imm16))); }
	ori(i: Instruction) { return assignGpr(i.rt, binop(gpr(i.rs), '|', u_imm32(i.u_imm16))); }
	xori(i: Instruction) { return assignGpr(i.rt, binop(gpr(i.rs), '^', u_imm32(i.u_imm16))); }

	mflo(i: Instruction) { return assignGpr(i.rd, lo()); }
	mfhi(i: Instruction) { return assignGpr(i.rd, hi()); }
	mfic(i: Instruction) { return assignGpr(i.rt, ic()); }
    mfc0(i: Instruction) { return assignGpr(i.rt, call(`state.${CpuStateFields.readCop0}`, [imm32(i.rd)])); }
    mtc0(i: Instruction) { return stm(call(`state.${CpuStateFields.writeCop0}`, [imm32(i.rd), gpr(i.rt)])); }
    cfc0(i: Instruction) { return assignGpr(i.rt, call(`state.${CpuStateFields.readCop0Control}`, [imm32(i.rd)])); }
    ctc0(i: Instruction) { return stm(call(`state.${CpuStateFields.writeCop0Control}`, [imm32(i.rd), gpr(i.rt)])); }
    eret() { return stms([stm(call(`state.${CpuStateFields.returnFromException}`, [])), ast.raw_stm('return;')]); }
    sync() { return ast.stm(); }

	mtlo(i: Instruction) { return assign(lo(), gpr(i.rs)); }
	mthi(i: Instruction) { return assign(hi(), gpr(i.rs)); }
	mtic(i: Instruction) { return assignIC(gpr(i.rt)); }

	slt(i: Instruction) { return assignGpr(i.rd, call(`state.${CpuStateFields.slt}`, [gpr(i.rs), gpr(i.rt)])); }
	sltu(i: Instruction) { return assignGpr(i.rd, call(`state.${CpuStateFields.sltu}`, [gpr(i.rs), gpr(i.rt)])); }
	slti(i: Instruction) { return assignGpr(i.rt, call(`state.${CpuStateFields.slt}`, [gpr(i.rs), imm32(i.imm16)])); }
	sltiu(i: Instruction) { return assignGpr(i.rt, call(`state.${CpuStateFields.sltu}`, [gpr(i.rs), <any>u_imm32(i.imm16)])); }

	movz(i: Instruction) { return _if(binop(gpr(i.rt), '==', imm32(0)), assignGpr(i.rd, gpr(i.rs))); }
	movn(i: Instruction) { return _if(binop(gpr(i.rt), '!=', imm32(0)), assignGpr(i.rd, gpr(i.rs))); }

	ext(i: Instruction) { return assignGpr(i.rt, call('BitUtils.extract', [gpr(i.rs), imm32(i.pos), imm32(i.size_e)])); }
	ins(i: Instruction) { return assignGpr(i.rt, call('BitUtils.insert', [gpr(i.rt), imm32(i.pos), imm32(i.size_i), gpr(i.rs)])); }

	clz(i: Instruction) { return assignGpr(i.rd, call('BitUtils.clz', [gpr(i.rs)])); }
	clo(i: Instruction) { return assignGpr(i.rd, call('BitUtils.clo', [gpr(i.rs)])); }
	seb(i: Instruction) { return assignGpr(i.rd, call('BitUtils.seb', [gpr(i.rt)])); }
	seh(i: Instruction) { return assignGpr(i.rd, call('BitUtils.seh', [gpr(i.rt)])); }

	wsbh(i: Instruction) { return assignGpr(i.rd, call('BitUtils.wsbh', [gpr(i.rt)])); }
	special3_nop() { return ast.stm(); }
	wsbw(i: Instruction) { return assignGpr(i.rd, call('BitUtils.wsbw', [gpr(i.rt)])); }

	_trace_state() { return stm(ast.call(`state.${CpuStateFields._trace_state}`, [])); }

	"mov.s"(i: Instruction) { return assignFpr_I(i.fd, fpr_i(i.fs)); }
	"add.s"(i: Instruction) { return scalarArithmetic(i, '+', CpuStateFields.fpuAdd); }
	"sub.s"(i: Instruction) { return scalarArithmetic(i, '-', CpuStateFields.fpuAdd); }
	"mul.s"(i: Instruction) { return scalarArithmetic(i, '*', CpuStateFields.fpuMul); }
	"div.s"(i: Instruction) { return scalarArithmetic(i, '/', CpuStateFields.fpuDiv); }
	"abs.s"(i: Instruction) { return assignFpr_I(i.fd, binop(fpr_i(i.fs), '&', imm32(0x7fffffff))); }
	"sqrt.s"(i: Instruction) { return assignFpr(i.fd, call(`state.${CpuStateFields.fpuSqrt}`, [fpr(i.fs)])); }
	"neg.s"(i: Instruction) { return assignFpr_I(i.fd, binop(fpr_i(i.fs), '^', imm32(0x80000000))); }

	min(i: Instruction) { return assignGpr(i.rd, call(`state.${CpuStateFields.min}`, [gpr(i.rs), gpr(i.rt)])); }
	max(i: Instruction) { return assignGpr(i.rd, call(`state.${CpuStateFields.max}`, [gpr(i.rs), gpr(i.rt)])); }

	div(i: Instruction) { return stm(call(`state.${CpuStateFields.div}`, [gpr(i.rs), gpr(i.rt)])); }
	divu(i: Instruction) { return stm(call(`state.${CpuStateFields.divu}`, [gpr(i.rs), gpr(i.rt)])); }

	mult(i: Instruction) { return stm(call(`state.${CpuStateFields.mult}`, [gpr(i.rs), gpr(i.rt)])); }
	multu(i: Instruction) { return stm(call(`state.${CpuStateFields.multu}`, [gpr(i.rs), gpr(i.rt)])); }
	madd(i: Instruction) { return stm(call(`state.${CpuStateFields.madd}`, [gpr(i.rs), gpr(i.rt)])); }
	maddu(i: Instruction) { return stm(call(`state.${CpuStateFields.maddu}`, [gpr(i.rs), gpr(i.rt)])); }
	msub(i: Instruction) { return stm(call(`state.${CpuStateFields.msub}`, [gpr(i.rs), gpr(i.rt)])); }
	msubu(i: Instruction) { return stm(call(`state.${CpuStateFields.msubu}`, [gpr(i.rs), gpr(i.rt)])); }

	cache(i: Instruction) { return stm(call(`state.${CpuStateFields.cache}`, [gpr(i.rs), imm32(i.rt), imm32(i.imm16)])); }

	syscall(i: Instruction) { return stm(call(`state.${CpuStateFields.syscall}`, [imm32(i.vsyscall)])); }
	"break"(i: Instruction) { return ast.raw_stm(`return state.${CpuStateFields.break}(${i.PC});`); }
	dbreak(i: Instruction) { return ast.debugger("dbreak"); }

	_storePC(_pc: number) {
		return assign(pc(), u_imm32(_pc));
	}

	private _branch(i: Instruction, cond: ANodeExpr) {
		return new BranchFlagStm(cond, i.PC + i.imm16 * 4 + 4);
	}

	beq(i: Instruction) { return this._branch(i, binop(gpr(i.rs), "==", gpr(i.rt))); }
	bne(i: Instruction) { return this._branch(i, binop(gpr(i.rs), "!=", gpr(i.rt))); }
	bltz(i: Instruction) { return this._branch(i, binop(gpr(i.rs), "<", imm32(0))); }
	blez(i: Instruction) { return this._branch(i, binop(gpr(i.rs), "<=", imm32(0))); }
	bgtz(i: Instruction) { return this._branch(i, binop(gpr(i.rs), ">", imm32(0))); }
	bgez(i: Instruction) { return this._branch(i, binop(gpr(i.rs), ">=", imm32(0))); }

	beql(i: Instruction) { return this.beq(i); }
	bnel(i: Instruction) { return this.bne(i); }
	bltzl(i: Instruction) { return this.bltz(i); }
	blezl(i: Instruction) { return this.blez(i); }
	bgtzl(i: Instruction) { return this.bgtz(i); }
	bgezl(i: Instruction) { return this.bgez(i); }

	bltzal(i: Instruction) { return stms([this.bltz(i), assignGpr(31, u_imm32(i.PC + 8))]); }
	bltzall(i: Instruction) { return stms([this.bltzl(i), assignGpr(31, u_imm32(i.PC + 8))]); }

	bgezal(i: Instruction) { return stms([this.bgez(i), assignGpr(31, u_imm32(i.PC + 8))]); }
	bgezall(i: Instruction) { return stms([this.bgezl(i), assignGpr(31, u_imm32(i.PC + 8))]); }

	bc1t(i: Instruction) { return this._branch(i, fpuBranchCondition(i.PC)); }
	bc1f(i: Instruction) { return this._branch(i, unop("!", fpuBranchCondition(i.PC))); }

	bc1tl(i: Instruction) { return this.bc1t(i); }
	bc1fl(i: Instruction) { return this.bc1f(i); }


	mfc1(i: Instruction) { return assignGpr(i.rt, ast.fpr_i(i.fs)); }
	mtc1(i: Instruction) { return assignFpr_I(i.fs, ast.gpr(i.rt)); }
	cfc1(i: Instruction) { return stm(call(`state.${CpuStateFields._cfc1_impl}`, [imm32(i.rd), imm32(i.rt)])); }
	ctc1(i: Instruction) { return stm(call(`state.${CpuStateFields._ctc1_impl}`, [imm32(i.rd), gpr(i.rt)])); }

	private fpuFloatToInt(i: Instruction, mode?: number) {
		const args: ANodeExpr[] = [fpr(i.fs)];
		if (mode !== undefined) args.push(imm32(mode));
		return assignFpr_I(i.fd, call(`state.${CpuStateFields.fpuFloatToInt}`, args));
	}

	"trunc.w.s"(i: Instruction) { return this.fpuFloatToInt(i, 1); }
	"round.w.s"(i: Instruction) { return this.fpuFloatToInt(i, 0); }
	"ceil.w.s"(i: Instruction) { return this.fpuFloatToInt(i, 2); }
	"floor.w.s"(i: Instruction) { return this.fpuFloatToInt(i, 3); }

	"cvt.s.w"(i: Instruction) { return assignFpr(i.fd, call(`state.${CpuStateFields.fpuIntToFloat}`, [fpr_i(i.fs)])); }
	"cvt.w.s"(i: Instruction) { return this.fpuFloatToInt(i); }

	///////////////////////////////////////////////////////////////////////////////
	// MEMORY
	///////////////////////////////////////////////////////////////////////////////
	
	sb  (i: Instruction) { return stm(call(`memory.${MemoryFields.sb}`  , [rs_imm16(i), gpr(i.rt)])); }
	sh  (i: Instruction) { return stm(call(`memory.${MemoryFields.sh}`  , [rs_imm16(i), gpr(i.rt)])); }
	sw  (i: Instruction) { return storeWord(i, gpr(i.rt)); }
    sc  (i: Instruction) { return stm(call(`state.${CpuStateFields.storeConditional}`, [rs_imm16(i), imm32(i.rt)])); }
	swc1(i: Instruction) { return storeWord(i, fpr_i(i.ft)); }
	swl (i: Instruction) { return stm(call(`memory.${MemoryFields.swl}` , [rs_imm16(i), gpr(i.rt)])); }
	swr (i: Instruction) { return stm(call(`memory.${MemoryFields.swr}` , [rs_imm16(i), gpr(i.rt)])); }

	lb  (i: Instruction) { return assignGpr  (i.rt, call(`memory.${MemoryFields.lb}`,   [rs_imm16(i)])); }
	lbu (i: Instruction) { return assignGpr  (i.rt, call(`memory.${MemoryFields.lbu}`,  [rs_imm16(i)])); }
	lh  (i: Instruction) { return assignGpr  (i.rt, call(`memory.${MemoryFields.lh}`,   [rs_imm16(i)])); }
	lhu (i: Instruction) { return assignGpr  (i.rt, call(`memory.${MemoryFields.lhu}`,  [rs_imm16(i)])); }
	lw  (i: Instruction) { return assignGpr(i.rt, loadWord(i)); }
    ll  (i: Instruction) { return stm(call(`state.${CpuStateFields.loadLinked}`, [rs_imm16(i), imm32(i.rt)])); }
	lwc1(i: Instruction) { return assignFpr_I(i.ft, loadWord(i)); }
	lwl (i: Instruction) { return assignGpr  (i.rt, call(`memory.${MemoryFields.lwl}`,  [rs_imm16(i), gpr(i.rt)])); }
	lwr (i: Instruction) { return assignGpr  (i.rt, call(`memory.${MemoryFields.lwr}`,  [rs_imm16(i), gpr(i.rt)])); }

	_callstackPush(i: Instruction) {
		//return stm(call('state.callstackPush', [imm32(i.PC)]));
		return ast.stm();
	}

	_callstackPop(i: Instruction) {
		//return stm(call('state.callstackPop', []));
		return ast.stm();
	}
		
	j(i: Instruction) {
		return stms([
			stm(assign(branchflag(), imm32(1))),
			stm(assign(branchpc(), u_imm32(i.jump_address)))
		]);
	}
	jr(i: Instruction) {
        const statements: ANodeStm[] = [];
        statements.push(stm(assign(branchflag(), imm32(1))));
		statements.push(stm(assign(branchpc(), binop_i(gpr(i.rs), '&', ~3))));
		if (i.rs == 31) {
			statements.push(this._callstackPop(i));
		}
		return stms(statements);
	}
	
	_jrOpt(i: Instruction) {
		return stms([stm(assign(branchpc(), gpr(i.rs)))]);
	}
	
	jal(i: Instruction) { return stms([this.j(i), this._callstackPush(i), assignGpr(31, u_imm32(i.PC + 8))]); }
	jalr(i: Instruction) { return stms([this.jr(i), this._callstackPush(i), assignGpr(i.rd, u_imm32(i.PC + 8)),]); }

	_comp(i: Instruction, condition: number, _signalling: number) {
        return call_stm(`state.${CpuStateFields.compareFpu}`, [fpr(i.fs), fpr(i.ft), imm32(condition), imm32(i.PC)]);
    }

	"c.f.s"(i: Instruction) { return this._comp(i, 0, 0); }
	"c.un.s"(i: Instruction) { return this._comp(i, 1, 0); }
	"c.eq.s"(i: Instruction) { return this._comp(i, 2, 0); }
	"c.ueq.s"(i: Instruction) { return this._comp(i, 3, 0); }
	"c.olt.s"(i: Instruction) { return this._comp(i, 4, 0); }
	"c.ult.s"(i: Instruction) { return this._comp(i, 5, 0); }
	"c.ole.s"(i: Instruction) { return this._comp(i, 6, 0); }
	"c.ule.s"(i: Instruction) { return this._comp(i, 7, 0); }

	"c.sf.s"(i: Instruction) { return this._comp(i, 0, 1); }
	"c.ngle.s"(i: Instruction) { return this._comp(i, 1, 1); }
	"c.seq.s"(i: Instruction) { return this._comp(i, 2, 1); }
	"c.ngl.s"(i: Instruction) { return this._comp(i, 3, 1); }
	"c.lt.s"(i: Instruction) { return this._comp(i, 4, 1); }
	"c.nge.s"(i: Instruction) { return this._comp(i, 5, 1); }
	"c.le.s"(i: Instruction) { return this._comp(i, 6, 1); }
	"c.ngt.s"(i: Instruction) { return this._comp(i, 7, 1); }
}

export const enum VCondition {
	FL, EQ, LT, LE, TR, NE, GE, GT,
	EZ, EN, EI, ES, NZ, NN, NI, NS
}
