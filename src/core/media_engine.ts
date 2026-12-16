import {CpuConfig, CpuState} from './cpu/cpu_core';
import type {SyscallManager} from './cpu/cpu_core';
import {interpretCpuInstruction} from './cpu/cpu_interpreter';
import {MathFloat} from '../global/math';
import {ProgramExitException} from '../global/utils';
import {Memory} from './memory';
import type {WordMmio} from './memory';
import type {KernelClock} from '../hle/manager/kernelclock';

const bootAddress = 0x1fc00000;
const sysregAddress = 0x1c100000;
const resetRegister = 0x4c;
const resetMediaEngine = 1 << 2;
const resetVme = 1 << 4;
const mediaEngineEntry = 0xbfc00040;
const haltOpcode = 0x70000000;
const engineClockMHz = 222;
const sliceMicroseconds = 64;

class MediaEngineMemory extends Memory {
    private readonly ram: Int32Array;
    private readonly vme = new Int32Array(0x40000 / 4);

    constructor(private readonly shared: Memory, private readonly engine: MediaEngine) {
        super();
        this.ram = new Int32Array((shared.mainRamSize > Memory.STANDARD_RAM_SIZE ? 4 : 2) * 1024 * 1024 / 4);
    }

    reset() { this.ram.fill(0); this.vme.fill(0); return this; }
    resetVme() { this.vme.fill(0); }

    private local(address: number, value?: number) {
        const physical = address & Memory.MASK;
        if (physical < this.ram.byteLength) {
            if (value !== undefined) this.ram[physical >>> 2] = value;
            return this.ram[physical >>> 2];
        }
        const offset = physical - Memory.DEFAULT_FRAME_ADDRESS;
        if (offset < 0 || offset >= Memory.VRAM_WINDOW_SIZE) return undefined;
        if (offset >= this.vme.byteLength || !this.engine.vmeClocked) return 0;
        if (value !== undefined) this.vme[offset >>> 2] = value;
        return this.vme[offset >>> 2];
    }

    lw(address: number) { return this.local(address) ?? this.shared.lw(address); }
    lwu(address: number) { return this.lw(address) >>> 0; }
    sw(address: number, value: number) {
        if (this.local(address, value) === undefined) this.shared.sw(address, value);
    }
    lbu(address: number) { return (this.lw(address & ~3) >>> ((address & 3) * 8)) & 0xff; }
    lb(address: number) { return (this.lbu(address) << 24) >> 24; }
    lhu(address: number) { return (this.lw(address & ~3) >>> ((address & 2) * 8)) & 0xffff; }
    lh(address: number) { return (this.lhu(address) << 16) >> 16; }
    sb(address: number, value: number) { this.storePart(address, 0xff, (address & 3) * 8, value); }
    sh(address: number, value: number) { this.storePart(address, 0xffff, (address & 2) * 8, value); }
    lwc1(address: number) { return MathFloat.reinterpretIntAsFloat(this.lw(address)); }
    swc1(address: number, value: number) { this.sw(address, MathFloat.reinterpretFloatAsInt(value)); }

    private storePart(address: number, mask: number, shift: number, value: number) {
        const word = address & ~3;
        this.sw(word, (this.lw(word) & ~(mask << shift)) | ((value & mask) << shift));
    }
}

export class MediaEngine implements WordMmio {
    private readonly boot = new Int32Array(0x100000 / 4);
    private readonly system = new Int32Array(0x100 / 4);
    private readonly memory: MediaEngineMemory;
    private state?: CpuState;
    private cancelSlice?: () => void;
    private lastRun = 0;

    constructor(memory: Memory, private readonly syscalls: SyscallManager, private readonly clock: KernelClock) {
        this.memory = new MediaEngineMemory(memory, this);
        // HLE bootstrap used until software installs its own reset program. Publish
        // the firmware's ready mailbox value before parking the secondary CPU.
        this.boot.set([0x3c1abfc0, 0x241bfffc, 0xaf5b0700, haltOpcode], 0x40 / 4);
        this.boot[0x700 / 4] = -4;
    }

    get vmeClocked() {
        return !(this.system[resetRegister / 4] & resetVme) && !!(this.system[0x50 / 4] & 0x20) &&
            !!(this.system[0x54 / 4] & 1);
    }

    readWord(address: number) {
        const bootOffset = address - bootAddress;
        if (bootOffset >= 0 && bootOffset < this.boot.byteLength) return this.boot[bootOffset >>> 2];
        const systemOffset = address - sysregAddress;
        if (systemOffset >= 0 && systemOffset < this.system.byteLength) return this.system[systemOffset >>> 2];
    }

    writeWord(address: number, value: number) {
        const bootOffset = address - bootAddress;
        if (bootOffset >= 0 && bootOffset < this.boot.byteLength) {
            this.boot[bootOffset >>> 2] = value;
            return true;
        }
        const systemOffset = address - sysregAddress;
        if (systemOffset < 0 || systemOffset >= this.system.byteLength) return false;
        const previous = this.system[systemOffset >>> 2];
        this.system[systemOffset >>> 2] = value;
        if (systemOffset === resetRegister) {
            if (value & resetVme) this.memory.resetVme();
            if (value & resetMediaEngine) {
                this.cancelSlice?.();
                this.cancelSlice = undefined;
                this.state = undefined;
            } else if (previous & resetMediaEngine) {
                this.state = new CpuState(this.memory, this.syscalls, new CpuConfig(true));
                this.state.setPC(mediaEngineEntry);
                this.lastRun = this.clock.microseconds;
                this.schedule();
            }
        }
        return true;
    }

    private schedule() {
        this.cancelSlice = this.clock.schedule(sliceMicroseconds, () => this.run());
    }

    private run() {
        this.cancelSlice = undefined;
        const state = this.state;
        if (!state) return;
        const now = this.clock.microseconds;
        const cycles = Math.min(2 * sliceMicroseconds, now - this.lastRun) * engineClockMHz;
        this.lastRun = now;
        try {
            for (let cycle = 0; cycle < cycles && this.state === state; cycle++) {
                const opcode = this.memory.fetchInstruction(state.PC);
                if (opcode === haltOpcode) {
                    state.advance_pc();
                    return;
                }
                // An unconditional spin with an empty delay slot has no more work before reset.
                if (opcode === 0x1000ffff && this.memory.fetchInstruction(state.PC + 4) === 0) return;
                interpretCpuInstruction(state);
            }
        } catch (error) {
            if (!ProgramExitException.is(error)) throw error;
            this.state = undefined;
            return;
        }
        if (this.state === state) this.schedule();
    }
}
