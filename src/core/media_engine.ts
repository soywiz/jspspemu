import {CpuConfig, CpuState} from './cpu/cpu_core';
import type {SyscallManager} from './cpu/cpu_core';
import {interpretCpuInstruction} from './cpu/cpu_interpreter';
import {Integer64} from '../global/int64';
import {MathFloat} from '../global/math';
import {registerStateCallback} from '../global/state_callback';
import {ProgramExitException} from '../global/utils';
import {Memory} from './memory';
import type {WordMmio} from './memory';
import {AudioFifo} from './audio_fifo';
import type {PspAudio} from './audio';
import type {KernelClock} from '../hle/manager/kernelclock';
import {MemoryPartition, OutOfMemoryError} from '../hle/manager/memory';

const bootAddress = 0x1fc00000;
const sysregAddress = 0x1c100000;
const cpuGearRegister = 0x1c200000;
const busGearRegister = 0x1c200004;
const interruptAddress = 0x1c300000;
const protectionAddress = 0x1c000000;
const semaphoreRegister = 0x48;
const resetRegister = 0x4c;
const busClockRegister = 0x50;
const avcPowerRegister = 0x70;
const fuseIdRegister = 0x90;
const fuseConfigRegister = 0x98;
const virtualFuseId = Integer64.fromBits(0x78abcdef, 0x00123456);
const virtualFuseConfig = 0x2400;
const avcPowerMailbox = 0x718;
const resetMediaEngine = 1 << 2;
const resetVme = 1 << 4;
const resetAvc = 1 << 5;
const dmacPlusBusClock = 1 << 4;
const awEdramBusClock = 1 << 3;
const avcPower = 1 << 2;
const mediaEngineEntry = 0xbfc00040;
const haltOpcode = 0x70000000;
const bootReadyMailbox = 0x700;
const bootReady = -4;
const bootstrap = [0x3c1abfc0, 0x241bfffc, 0xaf5b0700, haltOpcode];
const defaultPllMHz = 222;
const defaultCpuGear = 0x01ff01ff;
const defaultBusGear = 0x00010002;
const gearMask = 0x1ff;
const sliceMicroseconds = 64;
export const mediaCodecMemoryStart = 0x0018ea90;
export const mediaCodecMemoryEnd = 0x00200000;

class MediaEngineMemory extends Memory {
    private readonly ram: Int32Array;
    private readonly vme = new Int32Array(0x40000 / 4);

    constructor(private readonly shared: Memory, private readonly engine: MediaEngine) {
        super();
        this.ram = new Int32Array((shared.mainRamSize > Memory.STANDARD_RAM_SIZE ? 4 : 2) * 1024 * 1024 / 4);
    }

    reset() { this.ram.fill(0); this.vme.fill(0); return this; }
    resetVme() { this.vme.fill(0); }
    get ramSize() { return this.ram.byteLength; }
    clearRam(address: number, size: number) { new Uint8Array(this.ram.buffer).fill(0, address, address + size); }
    readRam(address: number, size: number) { return new Uint8Array(this.ram.buffer, address, size); }
    writeRam(address: number, data: Uint8Array) { new Uint8Array(this.ram.buffer).set(data, address); }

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

    lw(address: number) {
        return this.local(address) ?? this.engine.readMediaWord(address & 0x1ffffffc) ?? this.shared.lw(address);
    }
    lwu(address: number) { return this.lw(address) >>> 0; }
    sw(address: number, value: number) {
        if (this.local(address, value) === undefined && !this.engine.writeMediaWord(address & 0x1ffffffc, value)) {
            this.shared.sw(address, value);
        }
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
    private static readonly runSlice = registerStateCallback('mediaEngine.runSlice', (engine: MediaEngine) => engine.run());
    // Keep the reset template and its host instruction cache across save-state restores.
    private static readonly resetStates = new WeakMap<MediaEngine, CpuState>();
    private readonly boot = new Int32Array(0x100000 / 4);
    private readonly system = new Int32Array(0x100 / 4);
    private readonly protection = new Int32Array(0x50 / 4);
    private interruptMask = 0;
    private readonly memory: MediaEngineMemory;
    private heap?: MemoryPartition;
    readonly audioFifo: AudioFifo;
    private state?: CpuState;
    private cancelSlice?: () => void;
    private time = 0;
    private bootMode = 2;
    private cpuGear = defaultCpuGear;
    private busGear = defaultBusGear;
    private pllFrequency = defaultPllMHz;
    private instructionTime = 1 / defaultPllMHz;

    constructor(memory: Memory, private readonly syscalls: SyscallManager, private readonly clock: KernelClock, audio: PspAudio) {
        this.memory = new MediaEngineMemory(memory, this);
        this.audioFifo = new AudioFifo(audio);
        MediaEngine.resetStates.set(this, new CpuState(this.memory, this.syscalls, new CpuConfig(true)));
        // HLE bootstrap used until software installs its own reset program. Publish
        // the firmware's ready mailbox value before parking the secondary CPU.
        this.boot.set(bootstrap, 0x40 / 4);
        this.boot[bootReadyMailbox / 4] = bootReady;
    }

    get supportsExtendedAac() { return this.bootMode === 3; }
    private get resetState() { return MediaEngine.resetStates.get(this)!; }
    get cpuConfig() { return this.resetState.config; }
    get instructionCache() { return this.resetState.icache; }

    bootFirmware(mode: number) {
        const address = sysregAddress + resetRegister;
        const reset = this.system[resetRegister >>> 2];
        this.writeWord(address, reset | resetMediaEngine);
        this.bootMode = mode;
        this.boot.set(bootstrap, 0x40 / 4);
        this.boot[bootReadyMailbox / 4] = 0;
        this.writeWord(address, reset & ~resetMediaEngine);
        return sliceMicroseconds;
    }

    allocateMemory(size: number, clear = false) {
        const block = this.allocateMemoryBlock(size);
        if (!block) return 0;
        if (clear) this.memory.clearRam(block.low, size);
        return block.low;
    }

    allocateMemoryBlock(size: number, fromHigh = false) {
        if (!Number.isInteger(size) || size <= 0 || size > this.memory.ramSize) return undefined;
        if (!this.heap) {
            this.heap = new MemoryPartition('Media Engine RAM', 0x10000, this.memory.ramSize, false);
            this.heap.allocateSet(mediaCodecMemoryEnd - mediaCodecMemoryStart, mediaCodecMemoryStart, 'Audiocodec');
        }
        try {
            return fromHigh ? this.heap.allocateHigh(size, 'Media Engine buffer', 64) :
                this.heap.allocateLow(size, 'Media Engine buffer', 64);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return undefined;
            throw error;
        }
    }

    freeMemory(address: number) {
        if (address === mediaCodecMemoryStart) return;
        this.heap?.childPartitions.find(block => block.allocated && block.low === address)?.deallocate();
    }

    isLocalRamRange(address: number, size: number) {
        return size >= 0 && size <= this.memory.ramSize - (address & Memory.MASK);
    }

    writeLocalRam(address: number, data: Uint8Array) {
        this.memory.writeRam(address & Memory.MASK, data);
    }

    readLocalRam(address: number, size: number) {
        if (this.isLocalRamRange(address, size)) return this.memory.readRam(address & Memory.MASK, size);
    }

    setDmacPlusClock(enabled: boolean) {
        this.setSystemBit(busClockRegister, dmacPlusBusClock, enabled);
    }

    setAwEdramBusClock(enabled: boolean) {
        return this.setSystemBit(busClockRegister, awEdramBusClock, enabled);
    }

    setClockGear(cpu: boolean, numerator: number, denominator: number) {
        if (numerator < 0 || numerator > gearMask || denominator < 1 || denominator > gearMask || numerator > denominator) return false;
        const gear = (numerator << 16) | denominator;
        if (cpu) {
            const wasStopped = this.instructionTime === Infinity;
            this.cpuGear = gear;
            this.updateInstructionTime();
            if (wasStopped && numerator && this.state) {
                this.time = this.clock.microseconds;
                if (!this.cancelSlice) this.schedule();
            }
        } else {
            this.busGear = gear;
        }
        return true;
    }

    setPllFrequency(megahertz: number) {
        this.pllFrequency = megahertz;
        this.updateInstructionTime();
    }

    private updateInstructionTime() {
        const gear = this.cpuGear ?? defaultCpuGear;
        const pll = this.pllFrequency ?? defaultPllMHz;
        this.instructionTime = (gear & gearMask) / (pll * (gear >>> 16));
    }

    setSystemBit(register: number, bit: number, enabled: boolean) {
        const previous = this.system[register >>> 2];
        this.writeWord(sysregAddress + register, enabled ? previous | bit : previous & ~bit);
        return Number((previous & bit) !== 0);
    }

    tryLockSemaphore(memory: Memory) {
        const ownerBit = memory === this.memory ? 2 : 1;
        this.writeSemaphore(ownerBit, ownerBit);
        return this.system[semaphoreRegister >>> 2] === ownerBit ? 0 : -1;
    }

    unlockSemaphore(memory: Memory) {
        this.writeSemaphore(0, memory === this.memory ? 2 : 1);
        return 0;
    }

    private writeSemaphore(value: number, ownerBit: number) {
        const index = semaphoreRegister >>> 2;
        const otherBit = 3 ^ ownerBit;
        if (!(value & ownerBit)) this.system[index] &= ~ownerBit;
        else if (!(this.system[index] & otherBit)) this.system[index] |= ownerBit;
    }

    setAvcPower(enabled: boolean) {
        const power = this.system[avcPowerRegister >>> 2];
        if (enabled !== !!(power & avcPower)) {
            const reset = this.system[resetRegister >>> 2];
            if (enabled) {
                this.system[avcPowerRegister >>> 2] = power | avcPower;
                this.system[resetRegister >>> 2] = reset & ~resetAvc;
            } else {
                this.system[resetRegister >>> 2] = reset | resetAvc;
                this.system[avcPowerRegister >>> 2] = power & ~avcPower;
            }
        }
        this.boot[avcPowerMailbox >>> 2] = this.system[avcPowerRegister >>> 2] & avcPower;
    }

    get vmeClocked() {
        return !(this.system[resetRegister / 4] & resetVme) && !!(this.system[busClockRegister / 4] & 0x20) &&
            !!(this.system[0x54 / 4] & 1);
    }

    get fuseId() { return virtualFuseId; }
    get fuseConfig() { return virtualFuseConfig; }

    readWord(address: number) {
        const bootOffset = address - bootAddress;
        if (bootOffset >= 0 && bootOffset < this.boot.byteLength) return this.boot[bootOffset >>> 2];
        const systemOffset = address - sysregAddress;
        if (systemOffset === fuseIdRegister) return this.fuseId.low;
        if (systemOffset === fuseIdRegister + 4) return this.fuseId.high;
        if (systemOffset === fuseConfigRegister) return this.fuseConfig;
        if (systemOffset >= 0 && systemOffset < this.system.byteLength) return this.system[systemOffset >>> 2];
        const audioOffset = address - AudioFifo.address;
        if (audioOffset >= 0 && audioOffset < 0x80) return this.audioFifo.read(audioOffset, this.clock.microseconds);
    }

    writeWord(address: number, value: number) {
        const bootOffset = address - bootAddress;
        if (bootOffset >= 0 && bootOffset < this.boot.byteLength) {
            this.boot[bootOffset >>> 2] = value;
            return true;
        }
        const systemOffset = address - sysregAddress;
        if (systemOffset < 0 || systemOffset >= this.system.byteLength) {
            const audioOffset = address - AudioFifo.address;
            if (audioOffset < 0 || audioOffset >= 0x80) return false;
            this.audioFifo.write(audioOffset, value, this.clock.microseconds);
            return true;
        }
        if (systemOffset === semaphoreRegister) {
            this.writeSemaphore(value, 1);
            return true;
        }
        if (systemOffset >= fuseIdRegister && systemOffset <= fuseConfigRegister) return true;
        const previous = this.system[systemOffset >>> 2];
        this.system[systemOffset >>> 2] = value;
        if (systemOffset === resetRegister) {
            if (value & resetVme) this.memory.resetVme();
            if (value & resetMediaEngine) {
                this.cancelSlice?.();
                this.cancelSlice = undefined;
                this.state = undefined;
            } else if (previous & resetMediaEngine) {
                this.state = this.resetState.clone();
                this.state.setPC(mediaEngineEntry);
                this.interruptMask = 0;
                this.time = this.clock.microseconds;
                this.schedule();
            }
        }
        return true;
    }

    readMediaWord(address: number) {
        if (address === cpuGearRegister) return this.cpuGear ?? defaultCpuGear;
        if (address === busGearRegister) return this.busGear ?? defaultBusGear;
        const protectionOffset = address - protectionAddress;
        if (protectionOffset >= 0 && protectionOffset < this.protection.byteLength) return this.protection[protectionOffset >>> 2];
        const audioOffset = address - AudioFifo.address;
        if (audioOffset >= 0 && audioOffset < 0x80) return this.audioFifo.read(audioOffset, this.time);
        if (address === interruptAddress) return this.audioFifo.interrupt(this.time) & this.interruptMask;
        if (address === interruptAddress + 4) return this.audioFifo.interrupt(this.time);
        if (address === interruptAddress + 8) return this.interruptMask;
    }

    writeMediaWord(address: number, value: number) {
        if (address === cpuGearRegister || address === busGearRegister) {
            this.setClockGear(address === cpuGearRegister, (value >>> 16) & gearMask, value & gearMask);
            return true;
        }
        if (address === sysregAddress + semaphoreRegister) {
            this.writeSemaphore(value, 2);
            return true;
        }
        const protectionOffset = address - protectionAddress;
        if (protectionOffset >= 0 && protectionOffset < this.protection.byteLength) {
            this.protection[protectionOffset >>> 2] = value;
            return true;
        }
        const audioOffset = address - AudioFifo.address;
        if (audioOffset >= 0 && audioOffset < 0x80) {
            this.audioFifo.write(audioOffset, value, this.time);
            return true;
        }
        if (address !== interruptAddress + 8) return false;
        this.interruptMask = value;
        return true;
    }

    private schedule() {
        this.cancelSlice = this.clock.schedule(sliceMicroseconds, MediaEngine.runSlice(this));
    }

    private run() {
        this.cancelSlice = undefined;
        const state = this.state;
        if (!state) return;
        const now = this.clock.microseconds;
        const until = Math.min(now, this.time + 2 * sliceMicroseconds);
        try {
            while (this.time < until && this.state === state) {
                const instructionTime = this.instructionTime ?? 1 / defaultPllMHz;
                if (instructionTime === Infinity) {
                    this.time = now;
                    return;
                }
                const opcode = this.memory.fetchInstruction(state.PC);
                if (opcode === haltOpcode) {
                    if (!(state.readCop0(12) & 0x400) || !(this.interruptMask & AudioFifo.interrupt)) return;
                    const resume = this.audioFifo.nextInterrupt(this.time);
                    if (resume === Infinity) return;
                    this.time = resume;
                    if (this.time >= until) break;
                    state.advance_pc();
                } else {
                    // An unconditional spin with an empty delay slot has no more work before reset.
                    if (opcode === 0x1000ffff && this.memory.fetchInstruction(state.PC + 4) === 0) return;
                    interpretCpuInstruction(state);
                }
                this.time += instructionTime;
            }
        } catch (error) {
            if (!ProgramExitException.is(error)) throw error;
            this.state = undefined;
            return;
        }
        if (this.state === state) this.schedule();
    }
}
