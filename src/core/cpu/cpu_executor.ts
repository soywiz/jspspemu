import {CpuSpecialAddresses, CpuState} from "./cpu_core";
import {interpretCpuInstruction} from "./cpu_interpreter";
import {CpuBreakException, InterruptBreakException} from "../../global/utils";

export class CpuExecutor {
    static executeAtPC(state: CpuState, deadline = Infinity) {
        const previousDeadline = state.executionDeadline;
        state.executionDeadline = deadline;
        state.startThreadStep();
        //const expectedRA = this.RA;
        //while (this.PC != this.RA) {
        try {
            if (state.interpreted) {
                // noinspection InfiniteLoopJS
                while (true) {
                    if (state.PC == CpuSpecialAddresses.EXIT_INTERRUPT) state.throwInterruptBreakException();
                    if (state.PC == CpuSpecialAddresses.EXIT_THREAD) state.throwCpuBreakException();
                    if (state.PC == CpuSpecialAddresses.EXIT_CALLBACK) state.returnFromCallback();
                    if (state.PC == CpuSpecialAddresses.EXIT_EXTENDED_STACK) {
                        state.thread!.returnFromExtendedStack();
                        continue;
                    }
                    interpretCpuInstruction(state)
                    state.checkCycles(1);
                }
            } else {
                const blocks = state.icache.blocks;
                if (blocks && state.kernelClock && state.canRunWasmBlocks) {
                    return blocks.withRegisters(state, () => CpuExecutor.dispatch(state));
                }
                CpuExecutor.dispatch(state);
            }
        } catch (e) {
            if (InterruptBreakException.is(e)) return;
            throw e;
        } finally {
            state.executionDeadline = previousDeadline;
        }
    }

    private static dispatch(state: CpuState) {
        const clock = state.kernelClock;
        while (true) {
            if (clock && state.icache.blocks?.execute(state, Math.min(2048, clock.cyclesUntilDeadline))) continue;
            const linked = state.jumpCall;
            const next = linked?.PC === state.PC ? linked : state.getFunction(state.PC);
            next.run(state, clock);
        }
    }

    static executeAtPCAsync(state: CpuState) {
        state.startThreadStep();
        try {
            if (state.interpreted) {
                for (let n = 0; n < 100000; n++) {
                    if (state.PC == CpuSpecialAddresses.EXIT_INTERRUPT) state.throwInterruptBreakException();
                    if (state.PC == CpuSpecialAddresses.EXIT_THREAD) state.throwCpuBreakException();
                    if (state.PC == CpuSpecialAddresses.EXIT_CALLBACK) state.returnFromCallback();
                    if (state.PC == CpuSpecialAddresses.EXIT_EXTENDED_STACK) {
                        state.thread!.returnFromExtendedStack();
                        continue;
                    }
                    interpretCpuInstruction(state)
                }
            } else {
                state.getFunction(state.PC).execute(state);
            }
        } catch (e) {
            if (CpuBreakException.is(e)) return;
            if (InterruptBreakException.is(e)) return;
            throw e;
        }
    }
}
