import {Memory} from '../memory';
import type {CpuState} from './cpu_core';

export interface GuestBreakpointHit {
    pc: number;
    nextPc: number;
    threadId?: number;
    inDelaySlot: boolean;
    registers: number[];
}

export interface GuestDebugState {
    addresses: number[];
    hit?: GuestBreakpointHit;
}

export class GuestDebugger {
    private addresses = new Set<number>();
    private stopped?: {state: CpuState; hit: GuestBreakpointHit};
    private skip?: {state: CpuState; pc: number};
    private stepThread?: CpuState;

    constructor(private readonly onHit: (hit: GuestBreakpointHit) => void) {}

    get active() { return this.addresses.size > 0 || !!this.stepThread; }

    breakpoints(addresses?: readonly number[]): GuestDebugState {
        if (addresses !== undefined) {
            if (!Array.isArray(addresses) || addresses.length > 1024 ||
                Array.from(addresses).some(pc => !Number.isInteger(pc) || pc < 0 || pc > 0xffffffff || (pc & 3) !== 0)) {
                throw new RangeError('Breakpoints must be a list of aligned PSP addresses.');
            }
            this.addresses = new Set(addresses.map(pc => pc & Memory.MASK));
        }
        const hit = this.stopped?.hit;
        return {addresses: [...this.addresses], hit: hit && {...hit, registers: hit.registers.slice()}};
    }

    resume() {
        if (!this.stopped) return;
        this.skip = {state: this.stopped.state, pc: this.stopped.hit.pc};
        this.stopped = undefined;
    }

    step() {
        if (!this.stopped) throw new Error('Stop at a breakpoint before stepping.');
        this.stepThread = this.stopped.state;
    }

    beforeInstruction(state: CpuState) {
        const pc = state.PC >>> 0;
        if (this.skip?.state === state) {
            const skip = this.skip.pc === pc;
            this.skip = undefined;
            if (skip) return false;
        }
        if (this.stepThread !== state && !this.addresses.has(pc & Memory.MASK)) return false;
        this.stepThread = undefined;
        const hit = {pc, nextPc: state.nPC >>> 0, threadId: state.thread?.id, inDelaySlot: state.inBranchDelaySlot,
            registers: Array.from({length: 32}, (_, index) => state.getGPR(index) >>> 0)};
        this.stopped = {state, hit};
        this.onHit(hit);
        return true;
    }

    clear() {
        this.addresses.clear();
        this.stopped = this.stepThread = this.skip = undefined;
    }
}
