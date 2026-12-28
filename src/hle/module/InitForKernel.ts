import {EmulatorContext} from '../../emu/context';
import {SceKernelErrors} from '../SceKernelErrors';
import {LoadExecApiType} from '../loadExecApiType';
import {MemoryAnchor} from '../manager/memory';
import {I32, nativeFunction, U32} from '../utils';

enum BootDevice {
    Flash = 0x00,
    Disc = 0x20,
    UsbWlan = 0x30,
    MemoryStick = 0x40,
    InternalStorage = 0x50,
    Flash3 = 0x80,
}

enum ApplicationType {
    Vsh = 0x100,
    Updater = 0x110,
    Game = 0x200,
    Pops = 0x300,
    App = 0x400,
}

const CHUNK_COUNT = 16;
const EMPTY_CHUNK = -1;
const VSH_PARAM_CHUNK = 0;
const PARAM_SFO_CHUNK = 4;

export class InitForKernel {
    private chunks?: Int32Array;
    private paramSfo?: {address: number; size: number; blockId: number};
    private bootFile?: {address: number; blockId: number};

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

    setBootFileName(path: string) {
        const bytes = new TextEncoder().encode(path + '\0');
        const allocation = this.allocateBootMemory('SceInitFileName', bytes.byteLength);
        if (!allocation) return;
        this.context.memory.getPointerU8Array(allocation.block.low, bytes.byteLength).set(bytes);
        this.bootFile = {address: allocation.block.low, blockId: allocation.id};
    }

    clearBootFileName() {
        if (!this.bootFile) return;
        this.context.memoryManager.freeMemoryBlock(this.bootFile.blockId);
        this.bootFile = undefined;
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
    @I32 sceKernelBootFrom() { return this.bootDevice(false); }

    @nativeFunction(0x977A0F90, 600)
    @nativeFunction(0xEE67E450, 630)
    @nativeFunction(0x9D33A110, 660)
    @I32 sceKernelBootFromGo() { return this.bootDevice(true); }

    @nativeFunction(0x7A2333AD, 150)
    @I32 sceKernelInitApitype() {
        if (this.context.loadExecApiType !== undefined) return this.context.loadExecApiType;
        const device = this.context.executablePath?.split(':', 1)[0].toLowerCase();
        switch (device) {
            case 'disc0': case 'disc1': case 'umd0': case 'umd1': return LoadExecApiType.Disc;
            case 'ef0': return LoadExecApiType.Ef2;
            case undefined: case 'flash0': case 'flash1': case 'flash2': return LoadExecApiType.Flash;
            case 'flash3': return LoadExecApiType.Ms4;
            default: return LoadExecApiType.Ms2;
        }
    }

    @nativeFunction(0xA6E71B93, 150)
    @U32 sceKernelInitFileName() { return this.bootFile?.address ?? 0; }

    private bootDevice(portableStorage: boolean) {
        const api = this.sceKernelInitApitype();
        // The Go query reports the backing storage for disc emulation and media applications.
        if (portableStorage) {
            if (api === 0x112 || api === 0x113 || api === 0x116 || api === 0x117 ||
                api === 0x123 || api === 0x124 || api === 0x170) return BootDevice.MemoryStick;
            if (api === 0x114 || api === 0x115 || api === 0x118 || api === 0x119 ||
                api === 0x125 || api === 0x126 || api === 0x171) return BootDevice.InternalStorage;
            if (api === 0x160 || api === 0x161) return BootDevice.Flash;
        }
        if ((api >= 0x110 && api <= 0x119) || (api >= 0x120 && api <= 0x126) ||
            api === 0x160 || api === 0x161 || api === 0x170 || api === 0x171) return BootDevice.Disc;
        if (api >= 0x130 && api <= 0x133) return BootDevice.UsbWlan;
        if (api === LoadExecApiType.Ms4 && this.context.executablePath?.toLowerCase().startsWith('flash3:')) return BootDevice.Flash3;
        if (api >= 0x140 && api <= 0x145) return BootDevice.MemoryStick;
        if (api >= 0x151 && api <= 0x156) return BootDevice.InternalStorage;
        return BootDevice.Flash;
    }

    @nativeFunction(0x7233B5BC, 150)
    @I32 sceKernelApplicationType() {
        // A runtime created without a launch record uses the PSP game configuration.
        if (this.context.loadExecApiType === undefined && !this.context.executablePath) return ApplicationType.Game;

        // Init classifies the boot API independently of the executable's module attributes.
        switch (this.sceKernelInitApitype()) {
            case LoadExecApiType.DiscUpdater:
            case LoadExecApiType.Ms1:
            case LoadExecApiType.Ef1:
                return ApplicationType.Updater;
            case LoadExecApiType.Ms4:
            case LoadExecApiType.Ef4:
                return ApplicationType.App;
            case LoadExecApiType.Ms5:
            case LoadExecApiType.Ef5:
                return ApplicationType.Pops;

            case LoadExecApiType.GameEboot: case LoadExecApiType.GameBoot:
            case 0x112: case 0x113: case 0x114: case 0x115: case 0x116: case 0x118:
            case LoadExecApiType.Disc: case 0x122: case LoadExecApiType.DiscEmuMs1: case 0x124: case 0x125: case 0x126:
            case LoadExecApiType.UsbWlan: case 0x131: case 0x132: case 0x133:
            case LoadExecApiType.Ms2: case 0x142: case 0x145:
            case LoadExecApiType.Ef2: case 0x153: case 0x156:
            case 0x160: case 0x170: case 0x171:
                return ApplicationType.Game;
            default:
                return ApplicationType.Vsh;
        }
    }
}
