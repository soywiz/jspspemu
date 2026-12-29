import {NativeFunction, type CpuState, type IEmulatorContext} from '../../core/cpu/cpu_core';
import {CpuInstructions} from '../../core/cpu/cpu_instructions';
import {DataCacheOperation} from '../../core/cpu_data_cache';
import {Memory} from '../../core/memory';
import type {EmulatorContext} from '../../emu/context';
import {decodeLzo1x} from '../../format/lzo1x';
import {registerStateCallback} from '../../global/state_callback';
import {OutOfMemoryError} from '../manager/memory';
import type {Thread} from '../manager/thread';
import {CPUSTATE, I32, nativeFunction, STRING, THREAD, U32, VOID} from '../utils';
import {IoFileMgrForUser} from './iofilemgr/IoFileMgrForUser';
import {KDebugForKernel} from './KDebugForKernel';
import {LoadExecForKernel} from './LoadExecForKernel';
import {ModuleMgrForUser} from './ModuleMgrForUser';
import {SysclibForUser} from './SysclibForUser';

const configMagic = 0xB00B1E55;
const arkConfigSize = 148;
const arkPathOffset = 4;
const arkPathSize = 108;
const arkLauncherOffset = 124;
const arkLauncherSize = 20;
const seConfigFieldsSize = 34;
const seConfigSize = 36;
const rebootConfigSize = 0x240;
const rebootBufferSize = 0x5000;
const isoModeOffset = 8;
const isoTypeOffset = 9;
const isoPathOffset = 10;
const umdPathSize = 256;
const guestSyscallLimit = 8;

function guestJump(from: number, to: number) {
    if (((from + 4) >>> 28) !== (to >>> 28)) return;
    return 0x08000000 | ((to >>> 2) & 0x03ffffff);
}

export class SystemCtrlForKernel {
    private static readonly finishGuestSyscall = registerStateCallback('systemctrl.finishGuestSyscall',
        (thread: Thread, result: number, resultHigh: number) => {
            thread.state.V0 = result;
            thread.state.V1 = resultHigh;
        });
    private static readonly callGuestSyscall = registerStateCallback('systemctrl.callGuestSyscall',
        (address: number, _context: IEmulatorContext, state: CpuState) => {
            const thread = state.thread;
            if (!thread || state.insideInterrupt) {
                state.V0 = -1;
                return;
            }
            const args = Array.from({length: 8}, (_, index) => state.getGPR(4 + index));
            state.continueAfterSyscall(() => thread.beginCallback(address, args, SystemCtrlForKernel.finishGuestSyscall(thread)));
        });

    private readonly hleStubs = new Map<string, number>();
    private guestSyscalls?: Map<number, number>;
    private guestSyscallTargets?: Map<number, number>;
    private arkConfig = 0;
    private seConfig = 0;
    private rebootConfig = 0;
    // Older save states can still hold pointers to a standalone UMD path allocation.
    private umdPath = 0;
    private bootConfigIndex = 0;

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x56CEAF00, 150)
    @I32 sctrlKernelQuerySystemCall(@U32 address: number, @CPUSTATE state: CpuState) {
        if ((address & 3) !== 0 || !state.memory.isValidRange(address, 4)) return -1;
        const syscalls = this.guestSyscalls ??= new Map();
        const existing = syscalls.get(address);
        if (existing !== undefined) return existing;
        if (syscalls.size >= guestSyscallLimit) return -1;

        const number = state.syscallManager.register(SystemCtrlForKernel.guestSyscall(address));
        syscalls.set(address, number);
        return number;
    }

    private static guestSyscall(address: number) {
        const native = new NativeFunction();
        native.name = 'SystemCtrl guest syscall';
        native.call = SystemCtrlForKernel.callGuestSyscall(address);
        return native;
    }

    @nativeFunction(0xF988C1DC, 150)
    @VOID sctrlHENPatchSyscall(@U32 address: number, @U32 replacement: number, @CPUSTATE state: CpuState) {
        const syscalls = this.guestSyscalls;
        if (!state.thread?.isKernelMode || !syscalls?.has(replacement)) return;
        const original = address & Memory.MASK;
        for (const [initial, id] of syscalls) {
            const current = this.guestSyscallTargets?.get(id) ?? initial;
            if ((current & Memory.MASK) !== original) continue;
            state.syscallManager.registerWithId(id, SystemCtrlForKernel.guestSyscall(replacement));
            (this.guestSyscallTargets ??= new Map()).set(id, replacement);
        }
    }

    private allocateConfig(size: number, name: string) {
        const {memory, memoryManager} = this.context;
        try {
            const address = memoryManager.kernelPartition.allocateLow(size, name, 4).low;
            memory.memset(address, 0, size);
            return address;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    private arkConfigAddress() {
        if (this.arkConfig) return this.arkConfig;
        this.arkConfig = this.allocateConfig(arkConfigSize, 'ARK configuration');
        if (this.arkConfig) {
            const config = this.context.memory.getPointerStream(this.arkConfig, arkConfigSize)!;
            config.writeUInt32(configMagic);
            config.sliceFrom(arkPathOffset).writeStringz('ms0:/PSP/SAVEDATA/ARK_01234/');
            config.sliceFrom(112).writeStringz('JSPspEmu');
            config.sliceFrom(144).writeUInt8(4); // ARK's original PSP execution mode.
        }
        return this.arkConfig;
    }

    @nativeFunction(0xB00B1E55, 150)
    @U32 sctrlArkGetConfig(@U32 output: number) {
        const address = this.arkConfigAddress();
        if (address && this.context.memory.isValidRange(output, arkConfigSize)) this.context.memory.copy(address, output, arkConfigSize);
        return address;
    }

    setArkConfig(input: number) {
        const {memory} = this.context;
        if (!memory.isValidRange(input, arkConfigSize)) return -1;
        const address = this.arkConfigAddress();
        if (!address) return -1;
        memory.copy(input, address, arkConfigSize);
        return 0;
    }

    isArkLauncher() {
        const {executablePath, memory} = this.context;
        if (!executablePath) return false;
        const address = this.arkConfigAddress();
        if (!address) return false;
        const directory = memory.getPointerStream(address + arkPathOffset, arkPathSize)!.readStringz();
        const launcher = memory.getPointerStream(address + arkLauncherOffset, arkLauncherSize)!.readStringz();
        return executablePath === directory + (launcher || 'VBOOT.PBP');
    }

    @nativeFunction(0xD67E7551, 150)
    @U32 sctrlSEGetConfigInternal() {
        if (this.seConfig) return this.seConfig;
        this.seConfig = this.allocateConfig(seConfigSize, 'SE configuration');
        if (this.seConfig) this.context.memory.sw(this.seConfig, configMagic);
        return this.seConfig;
    }

    @nativeFunction(0x16C3B7EE, 150)
    @U32 sctrlSEGetConfig(@U32 output: number) {
        const address = this.sctrlSEGetConfigInternal();
        if (address && this.context.memory.isValidRange(output, seConfigSize)) this.context.memory.copy(address, output, seConfigSize);
        return address;
    }

    @nativeFunction(0x1DDDAD0C, 150)
    @I32 sctrlSESetConfig(@U32 input: number) {
        const {memory} = this.context;
        if (!memory.isValidRange(input, seConfigFieldsSize)) return -1;
        const address = this.sctrlSEGetConfigInternal();
        if (!address) return -1;
        memory.copy(input, address, seConfigFieldsSize);
        return 0;
    }

    @nativeFunction(0xBA21998E, 150)
    @U32 sctrlSEGetUmdFile() {
        if (this.umdPath) return this.umdPath;
        const address = this.rebootConfigAddress();
        return address ? address + isoPathOffset : 0;
    }

    @nativeFunction(0x5A35C948, 150)
    @I32 sctrlSESetUmdFile(@U32 input: number) {
        const {memory} = this.context;
        const size = input ? Math.min(umdPathSize - 1, memory.validRangeSize(input)) : 0;
        if (input && !size) return -1;
        const source = size ? memory.getPointerU8Array(input, size) : new Uint8Array(0);
        const terminator = source.indexOf(0);
        if (input && size < umdPathSize - 1 && terminator < 0) return -1;
        const bytes = source.slice(0, terminator < 0 ? size : terminator);
        const address = this.sctrlSEGetUmdFile();
        if (!address) return -1;
        memory.memset(address, 0, umdPathSize);
        memory.writeUint8Array(address, bytes);
        return 0;
    }

    @nativeFunction(0x70B92B45, 150)
    @U32 sctrlSEGetBootConfFileIndex() {
        return this.rebootConfig ? this.context.memory.lbu(this.rebootConfig + isoModeOffset) : this.bootConfigIndex ?? 0;
    }

    @nativeFunction(0xBC939DC1, 150)
    @I32 sctrlSESetBootConfFileIndex(@U32 index: number) {
        this.bootConfigIndex = index & 0xff;
        if (this.rebootConfig) this.context.memory.sb(this.rebootConfig + isoModeOffset, this.bootConfigIndex);
        return 0;
    }

    private rebootConfigAddress() {
        if (!this.rebootConfig) {
            this.rebootConfig = this.allocateConfig(rebootConfigSize, 'ARK reboot configuration');
            if (this.rebootConfig) {
                const {memory} = this.context;
                memory.sw(this.rebootConfig, configMagic);
                memory.sw(this.rebootConfig + 4, rebootBufferSize);
                memory.sb(this.rebootConfig + isoModeOffset, this.bootConfigIndex ?? 0);
            }
        }
        return this.rebootConfig;
    }

    @nativeFunction(0x18B687A6, 150)
    @U32 sctrlHENGetRebootexConfig(@U32 output: number) {
        const {memory} = this.context;
        if (output && !memory.isValidRange(output, rebootConfigSize)) return 0;
        const address = this.rebootConfigAddress();
        if (!address) return 0;
        if (this.umdPath) memory.copy(this.umdPath, address + isoPathOffset, umdPathSize);
        if (output) memory.copy(address, output, rebootConfigSize);
        return address;
    }

    @nativeFunction(0x31C6160D, 150)
    @VOID sctrlSESetDiscType(@U32 type: number) {
        const address = this.rebootConfigAddress();
        if (address) this.context.memory.sb(address + isoTypeOffset, type);
    }

    @nativeFunction(0xABEF849B, 150)
    @U32 sctrlSEGetDiscType() {
        return this.rebootConfig ? this.context.memory.lbu(this.rebootConfig + isoTypeOffset) : 0;
    }

    @nativeFunction(0x1C90BECB, 150)
    @U32 sctrlHENSetStartModuleHandler(@U32 address: number) {
        const loader = this.context.moduleManager.getByName('ModuleMgrForUser').getInstance(ModuleMgrForUser)!;
        return loader.replaceStartModuleHandler(address);
    }

    @nativeFunction(0x78E46415, 150)
    @U32 sctrlHENFindDriver(@STRING name: string | null, @THREAD thread: Thread) {
        if (!name || !thread?.isKernelMode) return 0;
        const io = this.context.moduleManager.getByName('IoFileMgrForKernel').getInstance(IoFileMgrForUser)!;
        const key = name.toLowerCase();
        const descriptor = io.findGuestDriverDescriptor(key);
        if (descriptor) return descriptor;
        if (key === 'msstor') return io.findGuestDriverDescriptor('eflash0a0f');
        if (key === 'msstor0p') return io.findGuestDriverDescriptor('eflash0a0f1p');
        return 0;
    }

    @nativeFunction(0x159AF5CC, 150)
    @U32 sctrlHENFindFunction(@STRING module: string | null, @STRING library: string | null, @U32 nid: number, @CPUSTATE state: CpuState) {
        const {moduleManager, memoryManager} = this.context;
        const target = moduleManager.findGuestFunction(library, nid, module);
        if (target !== undefined) return target;
        if (library === null) return 0;
        const fn = moduleManager.findByName(library)?.getByNid(nid);
        if (!fn || fn.unimplemented) return 0;

        const key = `${library}/${nid}`;
        const existing = this.hleStubs.get(key);
        if (existing !== undefined) return existing;
        let address: number;
        try {
            address = memoryManager.kernelPartition.allocateLow(8, 'SystemCtrl syscall stub', 4).low;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
        const syscall = state.syscallManager.register(fn);
        state.memory.sw(address, 0x03e00008); // jr $ra
        state.memory.sw(address + 4, (syscall << 6) | 0x0c);
        state.icache.invalidateGuestRange(address, 8);
        this.hleStubs.set(key, address);
        return address;
    }

    @nativeFunction(0x72F47790, 150)
    @nativeFunction(0x869F24E9, 150)
    @I32 sctrlHookImportByNID(@U32 descriptor: number, @STRING library: string | null, @U32 nid: number,
        @U32 target: number, @CPUSTATE state: CpuState) {
        const module = this.context.moduleManager.getGuestModuleByDescriptor(descriptor);
        const {memory} = state;
        if (!module || !library || (target > 0xffff && ((target & 3) || !memory.isValidRange(target, 4)))) return -1;
        let stub: number | undefined;
        try {
            stub = module.findGuestImport(library, nid);
        } catch {
            return -1;
        }
        if (stub === undefined) return -2;

        let instruction = 0x03e00008; // jr $ra
        let delay = 0;
        if (target <= 0xffff) {
            delay = 0x24020000 | target; // li $v0, immediate
        } else if (!(stub & 0x80000000) && (target & 0x80000000)) {
            const syscall = this.guestSyscalls?.get(target);
            if (syscall === undefined) return -3;
            delay = (syscall << 6) | 0x0c;
        } else {
            const jump = guestJump(stub, target);
            if (jump === undefined) return -1;
            instruction = jump;
        }
        memory.sw(stub, instruction);
        memory.sw(stub + 4, delay);
        memory.maintainDataCache(DataCacheOperation.WritebackInvalidate, stub, 8);
        state.icache.invalidateGuestRange(stub, 8);
        return 0;
    }

    @nativeFunction(0xDB39A3EC, 150)
    @I32 sctrlHENHijackFunction(@U32 patch: number, @U32 procedure: number, @U32 replacement: number,
        @U32 originalPointer: number, @CPUSTATE state: CpuState) {
        const kernel = !!(procedure & 0x80000000);
        if (kernel && !state.thread?.isKernelMode) return -1;
        const trampoline = kernel ? (patch | 0x80000000) >>> 0 : patch;
        const target = kernel ? (replacement | 0x80000000) >>> 0 : replacement;
        const {memory} = state;
        const ranges = [[trampoline, 20], [procedure, 12], [target, 4], [originalPointer, 4]];
        if (ranges.some(([address, size]) => (address & 3) || !memory.isValidRange(address, size) ||
            ((address & 0x80000000) && !state.thread?.isKernelMode))) return -1;
        const physical = ranges.map(([address, size]) => [address & Memory.MASK, size]);
        if (physical.some(([start, size], index) => physical.slice(index + 1).some(([other, length]) =>
            start < other + length && other < start + size))) return -1;

        const owner = this.context.moduleManager.findGuestModuleIdBySegment(procedure);
        if (owner === undefined || this.context.moduleManager.findGuestModuleIdBySegment(procedure + 8) !== owner) return -1;
        const redirect = guestJump(procedure, target);
        const resume = guestJump(trampoline + 12, procedure + 8);
        if (redirect === undefined || resume === undefined) return -1;
        const first = memory.lwu(procedure);
        const second = memory.lwu(procedure + 4);
        try {
            for (const word of [first, second]) {
                const instruction = CpuInstructions.instance.findByData(word);
                if (instruction.isJumpOrBranch || instruction.isSyscall || instruction.isBreak || instruction.name === 'eret') return -1;
            }
        } catch {
            return -1;
        }

        memory.sw(trampoline, first);
        memory.sw(trampoline + 4, second);
        memory.sw(trampoline + 8, 0);
        memory.sw(trampoline + 12, resume);
        memory.sw(trampoline + 16, 0);
        memory.sw(procedure, redirect);
        memory.sw(procedure + 4, 0);
        memory.sw(originalPointer, trampoline);
        memory.maintainDataCache(DataCacheOperation.WritebackInvalidate, trampoline, 20);
        memory.maintainDataCache(DataCacheOperation.WritebackInvalidate, procedure, 8);
        state.icache.invalidateGuestRange(trampoline, 20);
        state.icache.invalidateGuestRange(procedure, 8);
        return 0;
    }

    @nativeFunction(0x23833651, 150)
    @I32 sctrlGetThreadUIDByName(@STRING name: string | null) {
        if (name === null) return -1;
        for (const [id, thread] of this.context.threadManager.threadUids.entries()) {
            if (thread.name === name) return id;
        }
        return -1;
    }

    @nativeFunction(0x22A45DB7, 150)
    @I32 sctrlHENIsToolKit() {
        const debug = this.context.moduleManager.getByName('KDebugForKernel').getInstance(KDebugForKernel)!;
        return debug.sceKernelIsDevelopmentToolMode() ? 2 : debug.sceKernelIsToolMode();
    }

    @nativeFunction(0x2D10FB28, 150)
    @I32 sctrlKernelLoadExecVSHWithApitype(@I32 apiType: number, @STRING path: string | null, @U32 params: number, @THREAD thread: Thread) {
        const loadExec = this.context.moduleManager.getByName('LoadExecForKernel').getInstance(LoadExecForKernel)!;
        return loadExec.loadExecutableWithApiType(apiType, path, params, thread);
    }

    @nativeFunction(0xABA7F1B0, 150)
    @nativeFunction(0xAF22D576, 150)
    @I32 sctrlKernelLoadExecVSHMs2(@STRING path: string | null, @U32 params: number, @THREAD thread: Thread) {
        const loadExec = this.context.moduleManager.getByName('LoadExecForKernel').getInstance(LoadExecForKernel)!;
        return loadExec.sceKernelLoadExecVSHMs2(path, params, thread);
    }

    @nativeFunction(0x17691875, 150)
    @I32 sctrlFlushCache(@CPUSTATE state: CpuState) {
        state.icache.invalidateGuestAll();
        state.memory.maintainDataCache(DataCacheOperation.WritebackInvalidate);
        state.memory.invalidateDataAll.dispatch();
        return 0;
    }

    @nativeFunction(0xF9584CAD, 150)
    @U32 oe_malloc(@U32 size: number) {
        return this.context.moduleManager.getByName('SysclibForUser').getInstance(SysclibForUser)!.allocateKernel(size);
    }

    @nativeFunction(0x76C382FF, 150)
    @I32 lzo1x_decompress(@U32 source: number, @U32 sourceSize: number, @U32 destination: number,
        @U32 destinationSize: number, @U32 _workMemory: number) {
        const {memory} = this.context;
        const capacity = memory.validRangeSize(destination);
        if (!capacity || !memory.isValidRange(source, sourceSize) || !memory.isValidRange(destinationSize, 4)) return -1;

        // Unlike lzo1x_decompress_safe, this ABI uses destinationSize only as an output.
        const result = decodeLzo1x(memory.readBytes(source, sourceSize), capacity);
        if (typeof result === 'number') return result;
        if (result.length) memory.writeUint8Array(destination, result);
        memory.sw(destinationSize, result.length);
        return 0;
    }

    @nativeFunction(0x16100529, 150)
    @I32 LZ4_decompress_fast(@U32 source: number, @U32 destination: number, @I32 originalSize: number) {
        const {memory} = this.context;
        const available = memory.validRangeSize(source);
        if (!available || !memory.isValidRange(destination, originalSize)) return -1;

        const input = memory.getPointerU8Array(source, available);
        const output = new Uint8Array(originalSize);
        let read = 0, written = 0;
        const readLength = (base: number) => {
            if (base < 15) return base;
            let length = base;
            while (read < input.length) {
                const extra = input[read++];
                length += extra;
                if (extra !== 255) return length;
            }
            return -1;
        };

        while (read < input.length) {
            const token = input[read++];
            const literals = readLength(token >>> 4);
            if (literals < 0 || read + literals > input.length || written + literals > output.length) return -read - 1;
            output.set(input.subarray(read, read + literals), written);
            read += literals;
            written += literals;
            if (written === output.length) {
                memory.writeUint8Array(destination, output);
                return read;
            }

            if (read + 2 > input.length) return -read - 1;
            const offset = input[read] | (input[read + 1] << 8);
            read += 2;
            const match = readLength(token & 15);
            const end = written + match + 4;
            if (match < 0 || offset === 0 || offset > written || end > output.length) return -read - 1;
            for (; written < end; written++) output[written] = output[written - offset];
        }

        return -read - 1;
    }
}

export class ArkCtrl {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x6EAFC03D, 150)
    @I32 sctrlArkSetConfig(@U32 input: number) {
        const systemCtrl = this.context.moduleManager.getByName('SystemCtrlForKernel').getInstance(SystemCtrlForKernel)!;
        return systemCtrl.setArkConfig(input);
    }

    @nativeFunction(0x65C8280F, 150)
    @I32 sctrlArkIsLauncher() {
        const systemCtrl = this.context.moduleManager.getByName('SystemCtrlForKernel').getInstance(SystemCtrlForKernel)!;
        return Number(systemCtrl.isArkLauncher());
    }
}
