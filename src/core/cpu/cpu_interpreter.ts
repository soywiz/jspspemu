import {DecodingTable, Instructions, type InstructionType} from "./cpu_instructions";
import {CpuState} from "./cpu_core";

type InstructionHandler = (state: CpuState, value: number) => void;

function handlerCall(name: string) {
    const method = `int_${name}`;
    const quoted = JSON.stringify(method);
    return method in CpuState.prototype ? `state[${quoted}](); return;` : `state.int_unknown(${quoted}); return;`;
}

const primaryOpcodes: InstructionType[][] = Array.from({length: 64}, () => []);
for (const instruction of Instructions.instance.instructionTypeList) {
    primaryOpcodes[instruction.vm.value >>> 26].push(instruction);
}

// Keep each opcode's decoder small so execution during Wasm compilation
// does not have to warm up one large generated JavaScript function.
const handlers = primaryOpcodes.map((group): InstructionHandler => {
    if (!group.length) return state => state.int_reserved();
    const code = group.length === 1 ? handlerCall(group[0].name) :
        DecodingTable.createSwitch(group, handlerCall, 'state.int_reserved(); return;');
    return new Function('state', 'value', `"use strict"; ${code}`) as InstructionHandler;
});

export function interpretCpuInstruction(state: CpuState) {
    const value = state.fetchCpuInstruction(state.PC);
    state.IDATA = value;
    handlers[value >>> 26](state, value);
}
