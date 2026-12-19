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
                    if (state.PC == CpuSpecialAddresses.EXIT_EXTENDED_STACK) state.thread!.returnFromExtendedStack();
                    interpretCpuInstruction(state)
                    state.checkCycles(1);
                }
            } else {
                // Every compiled block in this dispatch runs on the same guest clock.
                const clock = state.kernelClock;
                // noinspection InfiniteLoopJS
                while (true) {
                    if (clock && state.icache.blocks?.execute(state, Math.min(2048, clock.cyclesUntilDeadline))) continue;
                    const linked = state.jumpCall;
                    const next = linked?.PC === state.PC ? linked : state.getFunction(state.PC);
                    next.run(state, clock);
                }
            }
        } catch (e) {
            if (InterruptBreakException.is(e)) return;
            throw e;
        } finally {
            state.executionDeadline = previousDeadline;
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
                    if (state.PC == CpuSpecialAddresses.EXIT_EXTENDED_STACK) state.thread!.returnFromExtendedStack();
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
