import type {CpuState} from '../../core/cpu/cpu_core';
import {DataCacheOperation} from '../../core/cpu_data_cache';
import type {EmulatorContext} from '../../emu/context';
import {OutOfMemoryError} from '../manager/memory';
import type {Thread} from '../manager/thread';
import {CPUSTATE, I32, nativeFunction, STRING, THREAD, U32} from '../utils';
import {KDebugForKernel} from './KDebugForKernel';
import {LoadExecForKernel} from './LoadExecForKernel';
import {ModuleMgrForUser} from './ModuleMgrForUser';
import {SysclibForUser} from './SysclibForUser';

export class SystemCtrlForKernel {
    private readonly hleStubs = new Map<string, number>();

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x1C90BECB, 150)
    @U32 sctrlHENSetStartModuleHandler(@U32 address: number) {
        const loader = this.context.moduleManager.getByName('ModuleMgrForUser').getInstance(ModuleMgrForUser)!;
        return loader.replaceStartModuleHandler(address);
    }

    @nativeFunction(0x159AF5CC, 150)
    @U32 sctrlHENFindFunction(@STRING module: string | null, @STRING library: string | null, @U32 nid: number, @CPUSTATE state: CpuState) {
        const {moduleManager, memoryManager} = this.context;
        const target = moduleManager.findGuestFunction(library, nid, module);
        if (target !== undefined) return target;
        if (library === null) return 0;
        const fn = moduleManager.findByName(library)?.getByNid(nid);
        if (!fn) return 0;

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
    @I32 sctrlKernelLoadExecVSHWithApitype(@I32 _apiType: number, @STRING path: string | null, @U32 params: number, @THREAD thread: Thread) {
        return this.sctrlKernelLoadExecVSHMs2(path, params, thread);
    }

    @nativeFunction(0xABA7F1B0, 150)
    @nativeFunction(0xAF22D576, 150)
    @I32 sctrlKernelLoadExecVSHMs2(@STRING path: string | null, @U32 params: number, @THREAD thread: Thread) {
        const loadExec = this.context.moduleManager.getByName('LoadExecForKernel').getInstance(LoadExecForKernel)!;
        return loadExec.sceKernelLoadExecVSHMs2(path, params, thread);
    }

    @nativeFunction(0x17691875, 150)
    @I32 sctrlFlushCache(@CPUSTATE state: CpuState) {
        state.icache.invalidateAll();
        state.memory.maintainDataCache(DataCacheOperation.WritebackInvalidate);
        state.memory.invalidateDataAll.dispatch();
        return 0;
    }

    @nativeFunction(0xF9584CAD, 150)
    @U32 oe_malloc(@U32 size: number) {
        return this.context.moduleManager.getByName('SysclibForUser').getInstance(SysclibForUser)!.allocateKernel(size);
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
