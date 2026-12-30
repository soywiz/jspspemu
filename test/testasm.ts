
import {assert, before, after, it, describe} from "./@microtest";
import {addressToHex, addressToHex2, CpuBreakException, StringDictionary} from "../src/global/utils";
import {MipsAssembler, MipsDisassembler} from "../src/core/cpu/cpu_assembler";
import {Instruction} from "../src/core/cpu/cpu_instruction";
import {Instructions} from "../src/core/cpu/cpu_instructions";
import {TestMemory} from "../src/core/memory";
import {CpuConfig, CpuState, SyscallManager} from "../src/core/cpu/cpu_core";
import {CpuExecutor} from "../src/core/cpu/cpu_executor";

export function ref() { } // Workaround to allow typescript to include this module

const assembler = new MipsAssembler();
const disassembler = new MipsDisassembler();

describe('MIPS assembly and disassembly', () => {
    it('assembles register aliases, immediate targets, forward labels and delay slots', async () => {
        const memory = new TestMemory(128);
        assembler.assembleToMemory(memory, 0, [
            'addiu $sp, $sp, -16', 'sw $ra, 12($sp)', 'lui $t1, 0x883',
            'jal 0x00000030', 'nop', 'beq $zero, $zero, restore', 'nop',
            'restore:', 'lw $ra, 12($sp)', 'jr $ra', 'addiu $sp, $sp, 16',
        ]);
        assert.equal(Array.from({length: 10}, (_, index) => memory.lwu(index * 4)).join(),
            [0x27bdfff0, 0xafbf000c, 0x3c090883, 0x0c00000c, 0, 0x10000001, 0,
                0x8fbf000c, 0x03e00008, 0x27bd0010].join());
        const error = await assert.catchExceptionAsync(async () => assembler.assemble(0, 'jal missing'));
        assert.ok(String(error).includes('missing'));
    });

    it('prints the real operand fields for scalar instructions', () => {
        const cases = [
            [0x08830000, 0x3c090883, 'lui $9, 0x883'],
            [0x08830000, 0x3529beef, 'ori $9, $9, 0xbeef'],
            [0x08830000, 0x112afffe, 'beq $9, $10, 0x0882fffc'],
            [0x8ffffffc, 0x0c000001, 'jal 0x90000004'],
            [0x08830000, 0x0320f809, 'jalr $31, $25'],
            [0x08830000, 0xc3a8fffc, 'll $8, -4($29)'],
            [0x08830000, 0x7d284180, 'ext $8, $9, 6, 9'],
            [0x08830000, 0x46031040, 'add.s $f1, $f2, $f3'],
            [0x08830000, 0x00000a8c, 'syscall 42'],
        ] as const;
        for (const [pc, word, expected] of cases) {
            const text = disassembler.disassemble(new Instruction(pc, word));
            assert.equal(text, expected);
            assert.equal(assembler.assemble(pc, text)[0].IDATA >>> 0, word);
        }
        assert.equal(assembler.assemble(0x08830000, 'jalr $t9')[0].IDATA, 0x0320f809);
    });

    it('renders VFPU register sizes, condition fields and prefixes', () => {
        const cases = [
            [0x604484a0, 'vadd.q R000, C100, C102'],
            [0xd2a68380, 'vcmovt.q C000, C030, 6'],
            [0x48620083, 'mfvc $2, CC'],
            [0xdf83bc00, 'vfim.s S030, -1'],
            [0xdc01cae4, 'vpfxs [-x, |y|, 2, 1/6]'],
            [0xde0003c1, 'vpfxd [[0:1]M, M, , [-1:1]]'],
        ] as const;
        for (const [word, expected] of cases) {
            assert.equal(disassembler.disassemble(new Instruction(0x08830000, word)), expected);
        }
    });

    it('renders every operand placeholder in the Allegrex opcode table', () => {
        for (const {name, vm} of Instructions.instance.instructions) {
            let visited = false;
            for (const bits of [0, 0x00ffffff]) {
                const word = vm.value | (bits & ~vm.mask);
                // More specific encodings inside this word belong to the instruction the decoder selects.
                if (Instructions.instance.decodeForExecution(word).name !== name) continue;
                visited = true;
                const text = disassembler.disassemble(new Instruction(0x08830000, word));
                assert.ok(!text.includes('UNHANDLED'), text);
            }
            assert.ok(visited, `No disassembly checked for ${name}`);
        }
    });
});

class TestSyscallManager extends SyscallManager {
    constructor() { super(null as any); }
    
	call(state: CpuState, id: number) {
    }
}

function executeProgram(gprInitial: StringDictionary<number>, program: string[]) {
    program = program.slice(0);
    program.push('break 0');
    const memory = new TestMemory(4096)
    const result = assembler.assembleToMemory(memory, 4, program);
    const cpuConfig = new CpuConfig()
    const state = new CpuState(memory, new TestSyscallManager(), cpuConfig);

    for (const [key, value] of Object.entries(gprInitial)) {
        if (key.substr(0, 1) == '$') {
            state.setGPR(parseInt(key.substr(1)), value);
        } else {
            (<any>state)[key] = gprInitial[key];
        }
    }

    state.setPC(result.entrypoint);
    state.SP = 0x10000;
   
    try {
        CpuExecutor.executeAtPC(state)
    } catch (e) {
        if (!CpuBreakException.is(e)) throw e;
    }
    return state;
}

function generateGpr3Matrix(op: string, vector: number[]) {
    const gprInitial: any = {};
    const outputMatrix: string[][] = [];
    for (let n = 0; n < vector.length; n++) gprInitial[`$${15 + n}`] = vector[n];

    for (let n = 0; n < vector.length; n++) {
        const program: string[] = [];
        for (let m = 0; m < vector.length; m++) {
            program.push(`${op} $${1 + m}, $${15 + n}, $${15 + m}`);
        }
        const state = executeProgram(gprInitial, program);
        const outputVector: string[] = [];
        for (let m = 0; m < vector.length; m++) outputVector.push(addressToHex2(state.getGPR(1 + m)).toUpperCase());
        outputMatrix.push(outputVector);
        //console.log(state);
    }
    return outputMatrix;
}

function assertProgram(description:string, gprInitial: any, program: string[], gprAssertions: StringDictionary<number>) {
    const state = executeProgram(gprInitial, program);
    //console.log(state);
    for (const [key, assertion] of Object.entries(gprAssertions)) {
		let value: number = 0;
		if (key.substr(0, 1) == '$') {
			value = state.getGPR(parseInt(key.substr(1)));
		} else {
			value = (<any>state)[key];
		}
        assert.equal(addressToHex(value), addressToHex(assertion), `${description}: ${key} == ${addressToHex(assertion)}`);
    }
}

describe('testasm cpu running', function () {
    it('simple', function () {
        assertProgram("subtract 1", {}, ["li r1, 100", "addiu r1, r1, -1"], { $1: 99 });
        assertProgram("xor", {"$1" : 0xFF00FF00, "$2" : 0x00FFFF00 }, ["xor r3, r1, r2"], { $3: 0xFFFF0000 });

        assertProgram(
            "some arithmetic",
            { $1: -1, $2: -1, $3: -1, $4: -1, $11: 11, $12: 12 },
            [
                "add  r1, r0, r11",
			    "add  r2, r0, r12",
			    "sub  r3, r2, r1",
			    "addi r4, r0, 1234",
            ],
            { $1 : 11, $2 : 12, $3: 1, $4 : 1234 }
        );
    });
    it('set less than', function () {
        assertProgram(
            "set less than",
            { "$1": 0x77777777, "$10": 0, "$11": -100, "$12": +100, "$20": 0, "$21": 7, "$22": -200 },
            [
                "sltu r1, r10, r20",
                "sltu r2, r10, r21",
                "sltu r3, r11, r22",
                "slt  r4, r11, r22",
            ],
            { "$1": 0, "$2": 1, "$3": 0, "$4": 0 }
        );
    });
    it('divide', function () {
        assertProgram("divide", {}, ["li r10, 100", "li r11, 12", "div r10, r11"], { HI: 4, LO: 8 });
    });
    it('branch1', function () {
        assertProgram(
            "branch beq",
            { "$1": 0, "$2": 0 },
            [
                ":label1",
                "addi r2, r2, 1",
                "beq r1, r0, label1",
                "addi r1, r1, 1",
            ],
            { "$1": 2, "$2": 2 }
        );
    });
    it('branch1_likely', function () {
        assertProgram(
            "branch beql",
            { "$1": 0, "$2": 0 },
            [
                ":label1",
                "addi r2, r2, 1",
                "beql r1, r0, label1",
                "addi r1, r1, 1",
            ],
            { "$1": 1, "$2": 2 }
        );
    });
    it('branch2', function () {
        assertProgram(
            "branch bne",
            { "$1": 0, "$2": 10 },
            [
                ":label1",
                "bne r1, r2, label1",
                "addi r1, r1, 1",
            ],
            { "$1": 11 }
        );
    });

    it('jal', function () {
        assertProgram(
            "jal",
            { "$1": 0 },
            [
                "jal func1",
                "addi r1, r0, 1",

                "j end",
                "nop",                
                ":func1",
                "jr r31",
                "add r1, r1, r1",
                
                ":end",
            ],
            { "$1": 2 }
        );
    });

    it('j_inside', function () {
        assertProgram(
            "j_inside",
            { "$1": 0, "$2": 20 },
            [
                ":start",
                "addi r1, r1, 1",
                "beq r1, r2, end",
                "nop",
                "j start",
                "nop",
                ":end",
            ],
            { "$1": 20 }
        );
    });
    
    it('j_inside2', function () {
        assertProgram(
            "j_inside2",
            { "$1": 0, "$30": 20 },
            [
                ":start",
                "addi r2, r2, 1",
                ".entrypoint",
                "addi r1, r1, 1",
                "beq r1, r30, end",
                "nop",
                "j start",
                "nop",
                ":end",
            ],
            { "$1": 20, "$2": 19 }
        );
    });

    it('shift', function () {
    });

    it('load/write', function () {
        assertProgram(
            "loadwrite",
            { "$1" : 0x7F, "$2" : 0x100 },
            [
                "sb r1, 4(r2)",
                "sb r1, 5(r2)",
                "sb r1, 6(r2)",
                "sb r1, 7(r2)",
                "lw r3, 4(r2)",
                "sw r3, 8(r2)",
                "lw r5, 8(r2)",
                "addi r5, r5, 1",
            ],
            { "$3": 0x7F7F7F7F, "$5": 0x7F7F7F80 }
        );
    });

    it('opcode add/addu', function () {
        const combineValues = [0x00000000, 0x00000001, 0x00000309, 0x80000000, 0x7FFFFFFF, 0xFFFFFFFF];
        const expectedMatrix = [
            ["00000000", "00000001", "00000309", "80000000", "7FFFFFFF", "FFFFFFFF"],
            ["00000001", "00000002", "0000030A", "80000001", "80000000", "00000000"],
            ["00000309", "0000030A", "00000612", "80000309", "80000308", "00000308"],
            ["80000000", "80000001", "80000309", "00000000", "FFFFFFFF", "7FFFFFFF"],
            ["7FFFFFFF", "80000000", "80000308", "FFFFFFFF", "FFFFFFFE", "7FFFFFFE"],
            ["FFFFFFFF", "00000000", "00000308", "7FFFFFFF", "7FFFFFFE", "FFFFFFFE"]
        ];
        const matrix_add = generateGpr3Matrix('add', combineValues);
        const matrix_addu = generateGpr3Matrix('addu', combineValues);

        assert.equal(JSON.stringify(expectedMatrix), JSON.stringify(matrix_add));
        assert.equal(JSON.stringify(expectedMatrix), JSON.stringify(matrix_addu));
    });

    it('opcode sub/subu', function () {
        const combineValues = [0x00000000, 0x00000001, 0x00000309, 0x80000000, 0x7FFFFFFF, 0xFFFFFFFF];
        const expectedMatrix = [
            ["00000000", "FFFFFFFF", "FFFFFCF7", "80000000", "80000001", "00000001"],
            ["00000001", "00000000", "FFFFFCF8", "80000001", "80000002", "00000002"],
            ["00000309", "00000308", "00000000", "80000309", "8000030A", "0000030A"],
            ["80000000", "7FFFFFFF", "7FFFFCF7", "00000000", "00000001", "80000001"],
            ["7FFFFFFF", "7FFFFFFE", "7FFFFCF6", "FFFFFFFF", "00000000", "80000000"],
            ["FFFFFFFF", "FFFFFFFE", "FFFFFCF6", "7FFFFFFF", "80000000", "00000000"]
        ];
        const matrix_sub = generateGpr3Matrix('sub', combineValues);
        const matrix_subu = generateGpr3Matrix('subu', combineValues);

        assert.equal(JSON.stringify(expectedMatrix), JSON.stringify(matrix_sub));
        assert.equal(JSON.stringify(expectedMatrix), JSON.stringify(matrix_subu));
    });

    it('opcode slvl', function () {
        const combineValues = [0x00000000, 0x00000001, 0x00000002, 0x0000000A, 0x0000001F, 0x00000020, 0x80000000, 0x7FFFFFFF, 0xFFFFFFFF];
        const expectedMatrix = [
			["00000000", "00000000", "00000000", "00000000", "00000000", "00000000", "00000000", "00000000", "00000000"],
			["00000001", "00000002", "00000004", "00000400", "80000000", "00000001", "00000001", "80000000", "80000000"],
			["00000002", "00000004", "00000008", "00000800", "00000000", "00000002", "00000002", "00000000", "00000000"],
			["0000000A", "00000014", "00000028", "00002800", "00000000", "0000000A", "0000000A", "00000000", "00000000"],
			["0000001F", "0000003E", "0000007C", "00007C00", "80000000", "0000001F", "0000001F", "80000000", "80000000"],
			["00000020", "00000040", "00000080", "00008000", "00000000", "00000020", "00000020", "00000000", "00000000"],
			["80000000", "00000000", "00000000", "00000000", "00000000", "80000000", "80000000", "00000000", "00000000"],
			["7FFFFFFF", "FFFFFFFE", "FFFFFFFC", "FFFFFC00", "80000000", "7FFFFFFF", "7FFFFFFF", "80000000", "80000000"],
			["FFFFFFFF", "FFFFFFFE", "FFFFFFFC", "FFFFFC00", "80000000", "FFFFFFFF", "FFFFFFFF", "80000000", "80000000"]
		];
        const matrix = generateGpr3Matrix('sllv', combineValues);
        assert.equal(JSON.stringify(expectedMatrix), JSON.stringify(matrix));
    });

    it('opcode mult', function () {
        assertProgram("mult", { "$1": 7, "$2": 9 }, ["mult $1, $2", ], { "LO": 7 * 9, "HI": 0 });
        assertProgram("mult", { "$1": -1, "$2": 9 }, ["mult $1, $2", ], { "LO": -1 * 9, "HI": -1 });
    });
});
