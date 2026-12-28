import { SceKernelErrors } from '../SceKernelErrors';
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {MemoryAnchor} from "../manager/memory";
import {CPUSTATE, I32, nativeFunction, PTR, STRING, U32} from "../utils";
import {CpuState} from "../../core/cpu/cpu_core";
import {KDebugForKernel} from "./KDebugForKernel";
import {SysMemForKernel} from "./SysMemForKernel";

export class SysMemUserForUser {
    static readonly devkitVersion = 0x06060110;

	constructor(private context: EmulatorContext) { }

    private get memory() { return this.context.memoryManager; }

    @nativeFunction(0x945E45DA, 600)
    @I32 sceKernelGetNpEnv(@U32 output: number) {
        const sysmem = this.context.moduleManager.getByName('SysMemForKernel').getInstance(SysMemForKernel)!;
        return sysmem.sceKernelGetNpEnv(output);
    }

    @nativeFunction(0x237DBD4F, 150)
    @nativeFunction(0x7158CE7E, 660)
    @I32 sceKernelAllocPartitionMemory(@I32 partitionId: number, @STRING name: string | null, @I32 anchor: MemoryAnchor,
                                       @U32 size: number, @U32 address: number) {
        return this.memory.allocateMemoryBlock(partitionId, name, anchor, size, address);
    }

    @nativeFunction(0xFE707FDF, 150)
    @I32 sceKernelAllocMemoryBlock(@STRING name: string | null, @U32 anchor: MemoryAnchor, @U32 size: number, @PTR options: Stream | null) {
        if (options && (options.available < 4 || options.readUInt32() !== 4)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
        if (anchor !== MemoryAnchor.Low && anchor !== MemoryAnchor.High) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_MEMBLOCK_ALLOC_TYPE;
        if (!size) return SceKernelErrors.ERROR_KERNEL_FAILED_ALLOC_MEMBLOCK;
        return this.memory.allocateMemoryBlock(2, name, anchor, size, 0);
    }

    @nativeFunction(0xDB83A952, 150)
    @I32 sceKernelGetMemoryBlockPtr(@I32 blockId: number, @PTR output: Stream | null) {
        const block = this.memory.memoryBlocks.get(blockId);
        if (block && output && output.available >= 4) output.writeUInt32(block.low);
        return 0;
    }

    @nativeFunction(0x50F61D8A, 150)
    @nativeFunction(0xB6D61D02, 150)
    @nativeFunction(0xC1A26C6F, 660)
    @I32 sceKernelFreePartitionMemory(@I32 blockId: number) {
        return this.memory.freeMemoryBlock(blockId);
    }

	@nativeFunction(0xF919F628, 150)
    @I32 sceKernelTotalFreeMemSize() {
        return this.context.memoryManager.userPartition.getTotalFreeMemory();
	}

	@nativeFunction(0x9D9A5BA1, 150)
    @nativeFunction(0xF12A62F7, 660)
    @U32 sceKernelGetBlockHeadAddr(@I32 blockId: number) {
        return this.memory.memoryBlocks.get(blockId)?.low ?? 0;
    }

    @nativeFunction(0x2A3E5280, 280)
    @U32 sceKernelQueryMemoryInfo(@U32 address: number, @U32 partitionPointer: number, @U32 blockPointer: number) {
        if ((address | partitionPointer | blockPointer) < 0) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION;
        const physical = address & 0x1fffffff;
        const memory = this.context.memory;
        const partition = this.memory.userPartition.contains(physical) ? 2 :
            physical < 0x08000000 || physical >= 0x08800000 ? 0 :
                physical < 0x08300000 ? 1 : physical < 0x08400000 ? 4 : 5;
        if (!partition) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        for (const pointer of [partitionPointer, blockPointer]) {
            if (pointer && (!memory.isValidAddress(pointer) || memory.availableAfterAddress(pointer) < 4)) {
                return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
            }
        }

        let blockId = 0;
        if (blockPointer) {
            // Partition queries accept mirrors. The allocation lookup uses the original user address.
            if (partition !== 2 || physical !== address) return SceKernelErrors.ERROR_KERNEL_UNKNOWN_UID;
            const allocation = this.memory.userPartition.childPartitions.find(block => block.allocated && block.contains(address));
            if (!allocation) return SceKernelErrors.ERROR_KERNEL_UNKNOWN_UID;
            let id = this.memory.getMemoryBlockId(allocation);
            if (id === undefined) {
                const thread = this.context.threadManager.threadUids.list().find(thread => thread.ownsStack(allocation));
                if (!thread) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_PERMISSION;
                id = this.memory.getStackBlockId(allocation);
            }
            blockId = id;
        }
        if (partitionPointer) memory.writeInt32(partitionPointer, partition);
        if (blockPointer) memory.writeInt32(blockPointer, blockId);
        return 0;
    }

    @nativeFunction(0xACBD88CA, 150)
    @U32 sceKernelTotalMemSize() { return this.memory.userPartition.size; }

	/**
		* Get the size of the largest free memory block.
		*/
	@nativeFunction(0xA291F107, 150)
    @I32 sceKernelMaxFreeMemSize() {
        return this.memory.getMaxUserMemoryBlockSize();
	}

	@nativeFunction(0x7591C7DB, 150)
	@nativeFunction(0x342061E5, 370)
	@nativeFunction(0x315AD3A0, 380)
	@nativeFunction(0xEBD5C3E6, 395)
	@nativeFunction(0x057E7380, 401)
	@nativeFunction(0x91DE343C, 500)
	@nativeFunction(0x7893F79A, 507)
	@nativeFunction(0x35669D4C, 600)
	@nativeFunction(0x1B4217BC, 603)
	@nativeFunction(0x358CA1BB, 606)
    @U32 sceKernelSetCompiledSdkVersion(@U32 sdkVersion: number) {
        this.context.compiledSdkVersion = sdkVersion;
        this.context.moduleManager?.findByName('SysMemForKernel')?.getInstance(SysMemForKernel)?.updateGameInfoVersions(true);
        return 0;
	}

	@nativeFunction(0xFC114573, 150)
    @nativeFunction(0xB4F00CB5, 660)
    @U32 sceKernelGetCompiledSdkVersion() {
        return this.context.compiledSdkVersion;
	}

	@nativeFunction(0xF77D77CB, 150)
    @U32 sceKernelSetCompilerVersion(@U32 version: number) {
        this.context.compilerVersion = version;
        this.context.moduleManager?.findByName('SysMemForKernel')?.getInstance(SysMemForKernel)?.updateGameInfoVersions();
        return 0;
	}

	@nativeFunction(0x3FC9AE6A, 150)
    @nativeFunction(0xC886B169, 660)
    @U32 sceKernelDevkitVersion() {
		return SysMemUserForUser.devkitVersion;
	}

	@nativeFunction(0x13A5ABEF, 150)
    @I32 sceKernelPrintf(@CPUSTATE state: CpuState, @U32 formatAddress: number) {
        const debug = this.context.moduleManager.findByName('KDebugForKernel')?.getInstance(KDebugForKernel);
        const result = debug?.dispatchKprintf(state, formatAddress, true);
        if (result !== undefined) return result;
        const format = state.memory.getPointerStream(formatAddress)?.readStringz();
        if (format === undefined) return 0;
        let gprIndex = 5;
        const memory = state.memory;

		const readParam = (type:string): string => {
			switch (type) {
				case '%s': return memory.readStringz(state.getGPR(gprIndex++))!
				case '%d': return String(state.getGPR(gprIndex++));
			}
			return `??[${type}]??`;
		};
		console.info(`sceKernelPrintf: ${format.replace(/%[dsux]/g, (data) => {
            return readParam(data);
        })}`);
		return 0;
	}
}
