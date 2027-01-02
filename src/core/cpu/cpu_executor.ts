import {CpuSpecialAddresses, CpuState} from "./cpu_core";
import {interpretCpuInstruction} from "./cpu_interpreter";
import type {WasmBlockCache} from "./cpu_wasm_blocks";
import {Memory} from "../memory";
import {CpuBreakException, InterruptBreakException, ProgramExitException} from "../../global/utils";

export class CpuExecutor {
    static executeAtPC(state: CpuState, deadline = Infinity) {
        const previousDeadline = state.executionDeadline;
        state.executionDeadline = deadline;
        state.startThreadStep();
        state.icache.syncFetchObservation();
        //const expectedRA = this.RA;
        //while (this.PC != this.RA) {
        try {
            const guestDebugger = state.icache.guestDebugger?.active ? state.icache.guestDebugger : undefined;
            if (state.interpreted || guestDebugger) {
                state.syncSequentialPC();
                // noinspection InfiniteLoopJS
                while (true) {
                    if (CpuExecutor.handleReturn(state)) continue;
                    if (guestDebugger?.beforeInstruction(state)) return;
                    interpretCpuInstruction(state)
                    state.checkCycles(1);
                }
            } else {
                if (state.config.backend === 'wasm') return CpuExecutor.runWasm(state);
                CpuExecutor.finishDelaySlots(state);
                const blocks = state.icache.blocks && state.icache.prepareWasmBlocks();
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

    private static finishDelaySlots(state: CpuState) {
        // A saved interpreter state can start inside a branch pair. A block entry has no branch context.
        while (state.inBranchDelaySlot) {
            interpretCpuInstruction(state);
            state.checkCycles(1);
        }
    }

    private static interpretAliasedInstructions(state: CpuState) {
        state.syncSequentialPC();
        do {
            interpretCpuInstruction(state);
            state.checkCycles(1);
        } while ((state.PC & ~Memory.MASK) || state.inBranchDelaySlot);
    }

    private static handleReturn(state: CpuState) {
        switch (state.PC) {
            case CpuSpecialAddresses.EXIT_INTERRUPT: state.throwInterruptBreakException();
            case CpuSpecialAddresses.EXIT_THREAD: state.throwCpuBreakException();
            case CpuSpecialAddresses.EXIT_CALLBACK: state.returnFromCallback();
            case CpuSpecialAddresses.EXIT_EXTENDED_STACK:
                state.thread!.returnFromExtendedStack();
                return true;
            default: return false;
        }
    }

    private static runWasm(state: CpuState, remaining = Infinity) {
        const blocks = state.icache.prepareWasmBlocks();
        if (blocks) return blocks.withRegisters(state, () => CpuExecutor.dispatchWasm(state, blocks, remaining));
        CpuExecutor.dispatchWasm(state, undefined, remaining);
    }

    private static dispatchWasm(state: CpuState, blocks: WasmBlockCache | undefined, remaining: number) {
        const clock = state.kernelClock;
        const countHostCycles = !state.insideInterrupt && state.executionDeadline !== Infinity;
        state.jumpCall = null;
        state.syncSequentialPC();
        while (remaining-- > 0) {
            const activeBlocks = blocks === state.icache.blocks ? blocks : undefined;
            if (activeBlocks?.execute(state, clock)) continue;
            if (CpuExecutor.handleReturn(state)) continue;
            const start = state.PC >>> 0;
            if (!(start & Memory.MASK)) throw new ProgramExitException('Trying to execute 0x00000000');
            const end = activeBlocks && state.canRunWasmBlocks
                ? state.icache.prepareWasmRegion(start, activeBlocks) : start + 4;
            // Interpret the uncovered part of a region while its Wasm blocks
            // compile. Each instruction still fetches the current guest word.
            do {
                interpretCpuInstruction(state);
                state.checkCompiledCycles(clock, 1, countHostCycles, 0);
            } while ((state.PC >>> 0) >= start && (state.PC >>> 0) < end && remaining-- > 0);
        }
    }

    private static dispatch(state: CpuState, remaining = Infinity) {
        const clock = state.kernelClock;
        while (remaining-- > 0) {
            if (state.icache.observesFetches && (state.PC & ~Memory.MASK)) {
                CpuExecutor.interpretAliasedInstructions(state);
                continue;
            }
            if (clock && state.icache.blocks?.execute(state, clock)) continue;
            const linked = state.jumpCall;
            const next = linked?.PC === state.PC ? linked : state.getFunction(state.PC);
            next.run(state, clock);
        }
    }

    static executeAtPCAsync(state: CpuState) {
        state.startThreadStep();
        state.icache.syncFetchObservation();
        try {
            if (state.interpreted) {
                state.syncSequentialPC();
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
            } else if (state.config.backend === 'wasm') {
                CpuExecutor.runWasm(state, 100000);
            } else {
                CpuExecutor.finishDelaySlots(state);
                if (state.icache.blocks) state.icache.prepareWasmBlocks();
                // A region can end at an import even when the guest call has more work.
                CpuExecutor.dispatch(state, 100000);
            }
        } catch (e) {
            if (CpuBreakException.is(e)) return;
            if (InterruptBreakException.is(e)) return;
            throw e;
        }
    }
}
