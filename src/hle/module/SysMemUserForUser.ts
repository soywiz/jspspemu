import { SceKernelErrors } from '../SceKernelErrors';
import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {MemoryAnchor} from "../manager/memory";
import {I32, nativeFunction, PTR, STRING, THREAD, U32, VOID} from "../utils";
import {Thread} from "../manager/thread";

export class SysMemUserForUser {
	constructor(private context: EmulatorContext) { }

    private get memory() { return this.context.memoryManager; }

    @nativeFunction(0x237DBD4F, 150)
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
    @I32 sceKernelFreePartitionMemory(@I32 blockId: number) {
        return this.memory.freeMemoryBlock(blockId);
    }

	@nativeFunction(0xF919F628, 150)
    @I32 sceKernelTotalFreeMemSize() {
        return this.context.memoryManager.userPartition.getTotalFreeMemory();
	}

	@nativeFunction(0x9D9A5BA1, 150)
    @U32 sceKernelGetBlockHeadAddr(@I32 blockId: number) {
        return this.memory.memoryBlocks.get(blockId)?.low ?? 0;
    }

	/**
		* Get the size of the largest free memory block.
		*/
	@nativeFunction(0xA291F107, 150)
    @I32 sceKernelMaxFreeMemSize() {
        return this.context.memoryManager.userPartition.getMaxContiguousFreeMemory();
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
        return 0;
	}

	@nativeFunction(0xFC114573, 150)
    @U32 sceKernelGetCompiledSdkVersion() {
        return this.context.compiledSdkVersion;
	}

	@nativeFunction(0xF77D77CB, 150)
    @U32 sceKernelSetCompilerVersion(@U32 _version: number) {
        return 0;
	}

	@nativeFunction(0x3FC9AE6A, 150)
    @U32 sceKernelDevkitVersion() {
		return 0x06060110;
	}

	@nativeFunction(0x13A5ABEF, 150)
    @VOID sceKernelPrintf(@THREAD thread: Thread, @STRING format: string) {
        let gprIndex = 5;
        const memory = this.context.memory;
        let state = thread.state;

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
		//console.warn(this.context.memory.readStringz(thread.state.GPR5));
	}
}
