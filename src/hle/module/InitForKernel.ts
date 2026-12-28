import {EmulatorContext} from '../../emu/context';
import {SceKernelErrors} from '../SceKernelErrors';
import {MemoryAnchor} from '../manager/memory';
import {I32, nativeFunction, U32} from '../utils';

enum BootDevice {
    Flash = 0x00,
    Disc = 0x20,
    MemoryStick = 0x40,
    InternalStorage = 0x50,
    Flash3 = 0x80,
}

const CHUNK_COUNT = 16;
const EMPTY_CHUNK = -1;
const VSH_PARAM_CHUNK = 0;
const PARAM_SFO_CHUNK = 4;

export class InitForKernel {
    private chunks?: Int32Array;
    private paramSfo?: {address: number; size: number; blockId: number};

    constructor(private context: EmulatorContext) {}

    initializeBootChunks() {
        if (this.sceKernelGetChunk(VSH_PARAM_CHUNK) >= 0) return;
        const allocation = this.allocateBootMemory('SceInitVSHParam', 32);
        if (!allocation) return;
        const {id, block} = allocation;
        const {memory} = this.context;
        for (let offset = 0; offset < 32; offset += 4) memory.sw(block.low + offset, 0);
        memory.sw(block.low, block.size);
        memory.sw(block.low + 4, 32);
        this.sceKernelRegisterChunk(VSH_PARAM_CHUNK, id);
    }

    setBootParamSfo(data: ArrayBuffer) {
        if (!data.byteLength) return;
        const allocation = this.allocateBootMemory('SceInitParamsfo', data.byteLength);
        if (!allocation) return;
        const {id, block} = allocation;
        this.context.memory.writeBytes(block.low, data);
        if (this.paramSfo) this.context.memoryManager.freeMemoryBlock(this.paramSfo.blockId);
        this.paramSfo = {address: block.low, size: data.byteLength, blockId: id};
        this.sceKernelRegisterChunk(PARAM_SFO_CHUNK, id);
    }

    private allocateBootMemory(name: string, size: number) {
        const {memoryManager} = this.context;
        const id = memoryManager.allocateMemoryBlock(1, name, MemoryAnchor.High, size, 0, true);
        const block = memoryManager.memoryBlocks.get(id);
        if (block) return {id, block};
    }

    @nativeFunction(0x2C6E9FE9, 150)
    @I32 sceKernelGetChunk(@I32 chunkId: number) {
        if (chunkId < 0 || chunkId >= CHUNK_COUNT) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_CHUNK_ID;
        return this.chunks?.[chunkId] ?? EMPTY_CHUNK;
    }

    @nativeFunction(0x1D3256BA, 150)
    @I32 sceKernelRegisterChunk(@I32 chunkId: number, @I32 blockId: number) {
        if (chunkId < 0 || chunkId >= CHUNK_COUNT) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_CHUNK_ID;
        (this.chunks ??= new Int32Array(CHUNK_COUNT).fill(EMPTY_CHUNK))[chunkId] = blockId;
        return blockId;
    }

    @nativeFunction(0xCE88E870, 150)
    @I32 sceKernelReleaseChunk(@I32 chunkId: number) {
        return this.sceKernelRegisterChunk(chunkId, EMPTY_CHUNK);
    }

    @nativeFunction(0xD83A9BD7, 150)
    @U32 sceKernelInitParamSfo(@U32 sizeAddress: number) {
        const {memory} = this.context;
        if (sizeAddress) {
            if ((sizeAddress & 3) || !memory.isValidRange(sizeAddress, 4)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
            memory.sw(sizeAddress, this.paramSfo?.size ?? 0);
        }
        return this.paramSfo?.address ?? 0;
    }

    @nativeFunction(0x27932388, 150)
    @I32 sceKernelBootFrom() {
        const device = this.context.executablePath?.split(':', 1)[0].toLowerCase();
        switch (device) {
            case 'disc0': case 'disc1': case 'umd0': case 'umd1': return BootDevice.Disc;
            case 'ef0': return BootDevice.InternalStorage;
            case 'flash0': case 'flash1': case 'flash2': return BootDevice.Flash;
            case 'flash3': return BootDevice.Flash3;
            default: return BootDevice.MemoryStick;
        }
    }

    @nativeFunction(0x7233B5BC, 150)
    @I32 sceKernelApplicationType() {
        return 0x200; // PSP game key configuration, used by the game's ELF loader.
    }
}
