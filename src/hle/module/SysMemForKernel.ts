import {EmulatorContext, PspGameParameters} from '../../emu/context';
import {pspModelForMemory} from '../../core/psp_model';
import type {CpuState} from '../../core/cpu/cpu_core';
import {MathUtils} from '../../global/math';
import {Stream} from '../../global/stream';
import {UidCollection} from '../../global/utils';
import {memoryBlockAlignment, MemoryAnchor, MemoryPartition, OutOfMemoryError} from '../manager/memory';
import {KernelUidTypes} from '../manager/uidtypes';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {CPUSTATE, I32, nativeFunction, PTR, STRING, U32} from '../utils';
import {registerStateTypes} from "../../global/state_callback";
import {SysMemUserForUser} from './SysMemUserForUser';

class KernelHeap {
    private readonly regions: MemoryPartition[];
    private readonly allocations = new Map<number, MemoryPartition>();

    constructor(private partition: MemoryPartition, private initial: MemoryPartition) {
        this.regions = [initial];
    }

    allocate(size: number, alignment: number) {
        if (size < 0 || size > this.partition.size) return 0;
        // Heap blocks have an eight-byte header before the aligned payload.
        const header = MathUtils.nextAligned(8, alignment);
        const bytes = header + MathUtils.nextAligned(Math.max(size, 1), 8);
        for (const region of this.regions) {
            const address = this.allocateIn(region, bytes, alignment, header);
            if (address) return address;
        }

        const regionSize = MathUtils.nextAligned(Math.max(this.initial.size, bytes), 0x100);
        try {
            const region = this.partition.allocateLow(regionSize, this.initial.name, 0x100);
            const address = this.allocateIn(region, bytes, alignment, header);
            if (address) this.regions.push(region);
            else region.deallocate();
            return address;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    private allocateIn(region: MemoryPartition, size: number, alignment: number, header: number) {
        try {
            const block = region.allocateLow(size, '', alignment);
            const address = block.low + header;
            this.allocations.set(address, block);
            return address;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
    }

    free(address: number) {
        const block = this.allocations.get(address);
        if (!block) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        this.allocations.delete(address);
        block.deallocate();
        const region = block.parent!;
        if (region !== this.initial && region.getTotalFreeMemory() === region.size) {
            this.regions.splice(this.regions.indexOf(region), 1);
            region.deallocate();
        }
        return 0;
    }

    delete() {
        for (const region of this.regions) region.deallocate();
    }
}

export class SysMemForKernel {
    private readonly heaps = new UidCollection<KernelHeap>(1, false);
    private gameInfo?: MemoryPartition;
    private uidTypes?: KernelUidTypes;
    private rebootKernel?: {address: number, gp: number};
    private npEnvironment = 'np';

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xC5A01FE3, 600)
    @nativeFunction(0x3125AAC7, 630)
    @nativeFunction(0x7FF2F35A, 660)
    @I32 sceKernelGetNpEnv(@U32 output: number) {
        const {memory} = this.context;
        if (!memory.isValidRange(output, 9)) return Errors.ERROR_INVALID_POINTER;
        memory.memset(output, 0, 9);
        memory.getPointerStream(output, 9)!.writeStringz(this.npEnvironment ?? 'np');
        return 0;
    }

    @nativeFunction(0xD391637C, 600)
    @nativeFunction(0x60AD6915, 630)
    @nativeFunction(0xA03CB480, 660)
    @I32 sceKernelSetNpEnv(@U32 input: number) {
        const {memory} = this.context;
        if (!memory.isValidRange(input, 8)) return Errors.ERROR_INVALID_POINTER;
        this.npEnvironment = memory.getPointerStream(input, 8)!.readStringz(8);
        return 0;
    }

    @nativeFunction(0x96A3CE2C, 150)
    @I32 sceKernelSetRebootKernel(@U32 address: number, @CPUSTATE state: CpuState) {
        this.rebootKernel = address ? {address, gp: state.GP} : undefined;
        return 0;
    }

    @nativeFunction(0xE73FBC0B, 150)
    @I32 sceKernelRebootKernel(@U32 argument: number, @CPUSTATE state: CpuState) {
        const callback = this.rebootKernel;
        if (!callback) return Errors.ERROR_ERROR;
        if ((callback.address & 3) || !state.memory.isValidRange(callback.address, 4)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        return this.context.interop.execute(state, callback.address, [argument], callback.gp);
    }

    @nativeFunction(0x237DBD4F, 150)
    @nativeFunction(0x7158CE7E, 660)
    @I32 sceKernelAllocPartitionMemory(@I32 partition: number, @STRING name: string | null, @I32 anchor: MemoryAnchor,
                                      @U32 size: number, @U32 address: number) {
        return this.context.memoryManager.allocateMemoryBlock(partition, name, anchor, size, address, true);
    }

    @nativeFunction(0xB6D61D02, 150)
    @nativeFunction(0x50F61D8A, 150)
    @I32 sceKernelFreePartitionMemory(@I32 id: number) {
        return this.context.memoryManager.freeMemoryBlock(id);
    }

    @nativeFunction(0x1C1FBFE7, 150)
    @nativeFunction(0x58148F07, 660)
    @I32 sceKernelCreateHeap(@I32 partitionId: number, @I32 size: number, @I32 flags: number, @STRING name: string | null) {
        if (partitionId <= 0 || partitionId > 6) return Errors.ERROR_KERNEL_ILLEGAL_PARTITION_ID;
        if (name === null) return Errors.ERROR_ERROR;
        if (size <= 0) return Errors.ERROR_KERNEL_FAILED_ALLOC_HEAPBLOCK;
        const partition = this.context.memoryManager.memoryPartitionsUid[partitionId];
        try {
            const region = partition.allocateLow(MathUtils.nextAligned(size, 0x100), name, 0x100);
            return this.heaps.allocate(new KernelHeap(partition, region));
        } catch (error) {
            if (error instanceof OutOfMemoryError) return Errors.ERROR_KERNEL_FAILED_ALLOC_HEAPBLOCK;
            throw error;
        }
    }

    @nativeFunction(0xC9805775, 150)
    @nativeFunction(0xDD6512D0, 660)
    @I32 sceKernelDeleteHeap(@I32 id: number) {
        const heap = this.heaps.get(id);
        if (!heap) return Errors.ERROR_KERNEL_UNKNOWN_UID;
        heap.delete();
        this.heaps.remove(id);
        return 0;
    }

    @nativeFunction(0x636C953B, 150)
    @nativeFunction(0x23D81675, 660)
    @U32 sceKernelAllocHeapMemory(@I32 id: number, @I32 size: number) {
        return this.heaps.get(id)?.allocate(size, 8) ?? 0;
    }

    @nativeFunction(0xEB7A74DB, 150)
    @nativeFunction(0xF2284ECC, 600)
    @U32 sceKernelAllocHeapMemoryWithOption(@I32 id: number, @I32 size: number, @PTR options: Stream | null) {
        let alignment = 8;
        if (options) {
            if (options.available < 8) return 0;
            options.readUInt32(); // The PSP accepts legacy option sizes and still reads the alignment.
            alignment = options.readUInt32() || 8;
            if (alignment < 4 || alignment > 0x80 || (alignment & (alignment - 1))) return 0;
        }
        return this.heaps.get(id)?.allocate(size, alignment) ?? 0;
    }

    @nativeFunction(0x7B749390, 150)
    @nativeFunction(0x87C2AB85, 660)
    @I32 sceKernelFreeHeapMemory(@I32 id: number, @U32 address: number) {
        return this.heaps.get(id)?.free(address) ?? Errors.ERROR_KERNEL_UNKNOWN_UID;
    }

    @nativeFunction(0x9697CD32, 150)
    @I32 sceKernelPartitionTotalFreeMemSize(@I32 partitionId: number) {
        if (partitionId <= 0 || partitionId > 6) return Errors.ERROR_KERNEL_ILLEGAL_PARTITION_ID;
        return this.context.memoryManager.memoryPartitionsUid[partitionId].getTotalFreeMemory();
    }

    @nativeFunction(0xE6581468, 150)
    @I32 sceKernelPartitionMaxFreeMemSize(@I32 partitionId: number) {
        if (partitionId <= 0 || partitionId > 6) return Errors.ERROR_KERNEL_ILLEGAL_PARTITION_ID;
        return this.context.memoryManager.memoryPartitionsUid[partitionId].getMaxContiguousFreeMemory(memoryBlockAlignment);
    }

    @nativeFunction(0x55A40B2C, 150)
    @nativeFunction(0xC4EEAF20, 660)
    @I32 sceKernelQueryMemoryPartitionInfo(@I32 id: number, @PTR output: Stream | null) {
        const manager = this.context.memoryManager;
        if (id < 1 || id > 6) return -1;
        const partition = manager.memoryPartitionsUid[id];
        if (!partition || !output || output.available < 16 || output.readUInt32() < 16) return -1;
        const attributes = partition === manager.kernelPartition ? 0xC : partition === manager.userPartition ? 3 : 0xF;
        output.writeUInt32(partition.low);
        output.writeUInt32(partition.size);
        output.writeUInt32(attributes);
        return 0;
    }

    @nativeFunction(0xE860BE8F, 150)
    @I32 sceKernelQueryMemoryBlockInfo(@I32 id: number, @PTR output: Stream | null) {
        const block = this.context.memoryManager.memoryBlocks.get(id);
        if (!block || !output || output.available < 56 || output.readUInt32() < 56) return -1;
        const name = block.name.slice(0, 31);
        output.writeString(name);
        output.writeBytes(new Uint8Array(32 - name.length));
        output.writeUInt32(0);
        output.writeUInt32(block.low);
        output.writeUInt32(block.guestAllocation?.size ?? block.size);
        output.writeUInt32(0);
        output.writeUInt32(0);
        return 0;
    }

    @nativeFunction(0xFB5BEB66, 150)
    @I32 sceKernelResizeMemoryBlock(@I32 id: number, @I32 left: number, @I32 right: number) {
        return this.context.memoryManager.resizeMemoryBlock(id, left, right);
    }

    @nativeFunction(0x915EF4AC, 150)
    @nativeFunction(0x012071B7, 380)
    @nativeFunction(0x02707A77, 395)
    @nativeFunction(0x20500D8B, 420)
    @nativeFunction(0xBBCC8D4B, 500)
    @nativeFunction(0xF17D7F21, 570)
    @nativeFunction(0x7BC702B2, 600)
    @nativeFunction(0xC8D26E46, 630)
    @nativeFunction(0xF7E78B33, 660)
    @I32 sceKernelSeparateMemoryBlock(@I32 id: number, @U32 cutBefore: number, @U32 size: number) {
        return this.context.memoryManager.separateMemoryBlock(id, cutBefore !== 0, size);
    }

    @nativeFunction(0x5EBE73DE, 150)
    @nativeFunction(0x8C851B7A, 380)
    @nativeFunction(0xEB5817FD, 395)
    @nativeFunction(0x05B31B82, 420)
    @nativeFunction(0x978DEAEC, 500)
    @nativeFunction(0x7D35A0A0, 570)
    @nativeFunction(0x138082C6, 600)
    @nativeFunction(0x0B791D79, 630)
    @nativeFunction(0x1AB50974, 660)
    @I32 sceKernelJointMemoryBlock(@I32 first: number, @I32 second: number) {
        return this.context.memoryManager.joinMemoryBlocks(first, second);
    }

    @nativeFunction(0xEE867074, 150)
    @nativeFunction(0x6AB69B9A, 380)
    @nativeFunction(0xF480558F, 395)
    @nativeFunction(0xBA0B1C9A, 420)
    @nativeFunction(0x3D4B9F09, 500)
    @nativeFunction(0x27A45A12, 570)
    @nativeFunction(0x5FBC6777, 600)
    @nativeFunction(0x30D2160C, 630)
    @nativeFunction(0x8E742787, 660)
    @I32 sceKernelSizeLockMemoryBlock(@I32 id: number) {
        return this.context.memoryManager.lockMemoryBlockSize(id);
    }

    @nativeFunction(0xFAF29F34, 150)
    @I32 sceKernelQueryMemoryInfo(@U32 address: number, @PTR partition: Stream | null, @PTR uid: Stream | null) {
        const block = this.context.memoryManager.findMemoryBlock(address);
        if (!block || (partition && partition.available < 4) || (uid && uid.available < 4)) return -1;
        partition?.writeUInt32(block.partition);
        uid?.writeUInt32(block.id);
        return 0;
    }

    @nativeFunction(0xF12A62F7, 660)
    @nativeFunction(0x52B54B93, 630)
    @nativeFunction(0xFEB5C72B, 600)
    @nativeFunction(0x2BDA1AC9, 570)
    @nativeFunction(0x950BCB31, 500)
    @nativeFunction(0x9E55F4DA, 420)
    @nativeFunction(0x5136926D, 395)
    @nativeFunction(0xBC3AFFF2, 380)
    @nativeFunction(0x9D9A5BA1, 100)
    @U32 sceKernelGetBlockHeadAddr(@I32 id: number) {
        return this.context.memoryManager.memoryBlocks.get(id)?.low ?? 0;
    }

    @nativeFunction(0x181065AB, 660)
    @U32 sceKernelMemcpy(@U32 destination: number, @U32 source: number, @U32 size: number) {
        return this.sceKernelMemmove(destination, source, size);
    }

    @nativeFunction(0x9BAC123D, 150)
    @U32 sceKernelMemmove(@U32 destination: number, @U32 source: number, @U32 size: number) {
        const memory = this.context.memory;
        if (size && memory.isValidRange(source, size) && memory.isValidRange(destination, size)) {
            memory.copy(source, destination, size);
        }
        return destination;
    }

    @nativeFunction(0x8AE776AF, 660)
    @nativeFunction(0x2CFE3B22, 630)
    @nativeFunction(0x74F3DC82, 600)
    @nativeFunction(0x2358E4B1, 570)
    @nativeFunction(0x10652B45, 500)
    @nativeFunction(0x48BC0048, 420)
    @nativeFunction(0xCFF98084, 395)
    @nativeFunction(0xB232294A, 380)
    @nativeFunction(0xA089ECA4, 150)
    @U32 sceKernelMemset(@U32 address: number, @I32 value: number, @U32 size: number) {
        const memory = this.context.memory;
        if (size && memory.isValidRange(address, size)) memory.memset(address, value, size);
        return address;
    }

    @nativeFunction(0x22A114DC, 150)
    @I32 sceKernelMemset32(@U32 address: number, @U32 value: number, @U32 size: number) {
        const memory = this.context.memory;
        const length = size - size % 4;
        if ((address & 3) || !memory.isValidRange(address, length)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        for (let offset = 0; offset < length; offset += 4) memory.sw(address + offset, value);
        return 0;
    }

    @nativeFunction(0x07C586A1, 660)
    @nativeFunction(0x6373995D, 280)
    @nativeFunction(0x4823B9D9, 395)
    @nativeFunction(0xDA07DC6E, 500)
    @nativeFunction(0x864EBFD7, 600)
    @nativeFunction(0x458A70B5, 631)
    @nativeFunction(0xA3B0B6BC, 660)
    @I32 sceKernelGetModel() {
        return pspModelForMemory(this.context.memory).kernelId;
    }

    @nativeFunction(0x6D9E2DD6, 150)
    @U32 sceKernelSysMemRealMemorySize() { return this.context.memory.mainRamSize; }

    @nativeFunction(0x3FC9AE6A, 150)
    @U32 sceKernelDevkitVersion() { return SysMemUserForUser.devkitVersion; }

    @nativeFunction(0xB4F00CB5, 660)
    @nativeFunction(0xF0E0AB7A, 630)
    @nativeFunction(0xB9796F69, 600)
    @nativeFunction(0xF3A2E92B, 570)
    @nativeFunction(0x2CFF6F90, 500)
    @nativeFunction(0x1DFCB40D, 420)
    @nativeFunction(0x12720EDA, 395)
    @nativeFunction(0x9110439F, 380)
    @nativeFunction(0xFC114573, 200)
    @U32 sceKernelGetCompiledSdkVersion() { return this.context.compiledSdkVersion; }

    private writeGameInfoString(address: number, length: number, value: string) {
        const memory = this.context.memory;
        for (let index = 0; index <= length; index++) {
            memory.sb(address + index, index < length ? value.charCodeAt(index) || 0 : 0);
        }
    }

    private writeGameParameters(address: number, params: PspGameParameters, present: boolean) {
        const memory = this.context.memory;
        this.writeGameInfoString(address + 68, 13, params.product);
        this.writeGameInfoString(address + 88, 7, params.firmwareVersion);
        this.writeGameInfoString(address + 180, 10, params.savedataId);
        this.writeGameInfoString(address + 196, 7, params.appVersion);
        memory.sw(address + 84, params.parental);
        memory.sw(address + 212, params.bootable);
        memory.sw(address + 216, params.opnssmpVersion);
        const flags = memory.lwu(address + 4);
        memory.sw(address + 4, present ? flags | 0x100 : flags & ~0x100);
    }

    updateGameInfoVersions(setSdk = false) {
        if (!this.gameInfo) return;
        const address = this.gameInfo.low;
        const memory = this.context.memory;
        memory.sw(address + 100, this.context.compiledSdkVersion);
        memory.sw(address + 104, this.context.compilerVersion ?? 0);
        if (setSdk) memory.sw(address + 4, memory.lwu(address + 4) | 0x1000);
    }

    @nativeFunction(0xCD617A94, 200)
    @nativeFunction(0xB1634112, 380)
    @nativeFunction(0xB3C487AF, 395)
    @nativeFunction(0xB7BB3534, 420)
    @nativeFunction(0x0D547E7F, 500)
    @nativeFunction(0x2694D47F, 570)
    @nativeFunction(0xAB5E85E5, 600)
    @nativeFunction(0x3C4C5630, 630)
    @nativeFunction(0xEF29061C, 660)
    @U32 sceKernelGetGameInfo() {
        if (this.gameInfo) return this.gameInfo.low;
        const size = 220;
        try {
            this.gameInfo = this.context.memoryManager.kernelPartition.allocateHigh(size, 'SceGameInfo', 4);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
        const memory = this.context.memory;
        const address = this.gameInfo.low;
        for (let offset = 0; offset < size; offset += 4) memory.sw(address + offset, 0);
        memory.sw(address, size);
        const {gameId, gameParameters} = this.context;
        if (gameParameters) this.writeGameParameters(address, gameParameters, true);
        else if (/^[A-Z]{4}\d{5}$/.test(gameId)) {
            this.writeGameInfoString(address + 68, 13, gameId);
            memory.sw(address + 4, 0x100);
        }
        this.updateGameInfoVersions(this.context.compiledSdkVersion !== 0);
        return address;
    }

    @nativeFunction(0x4BFF26D9, 600)
    @nativeFunction(0x2A3505B9, 630)
    @nativeFunction(0x807179E7, 660)
    @U32 sceKernelSetParamSfo(@PTR product: Stream | null, @U32 parental: number, @PTR savedataId: Stream | null,
        @PTR appVersion: Stream | null, @U32 bootable: number, @U32 opnssmpVersion: number, @PTR firmwareVersion: Stream | null) {
        const address = this.sceKernelGetGameInfo();
        if (!address) return Errors.ERROR_KERNEL_NO_MEMORY;
        this.writeGameParameters(address, {
            product: product?.readStringz(13) ?? '', parental, savedataId: savedataId?.readStringz(10) ?? '',
            appVersion: appVersion?.readStringz(7) ?? '', bootable, opnssmpVersion, firmwareVersion: firmwareVersion?.readStringz(7) ?? '',
        }, product !== null || parental !== 0 || savedataId !== null || appVersion !== null || firmwareVersion !== null);
        return 0;
    }

    @nativeFunction(0x1404C1AA, 660)
    @U32 sceKernelSetUmdCacheOn(@U32 mode: number) {
        const address = this.sceKernelGetGameInfo();
        if (!address) return Errors.ERROR_KERNEL_NO_MEMORY;
        const memory = this.context.memory;
        memory.sw(address + 96, mode);
        memory.sw(address + 4, memory.lwu(address + 4) | 0x200);
        return 0;
    }

    private get uidManager() { return this.uidTypes ??= new KernelUidTypes(this.context); }

    @nativeFunction(0x536AD5E1, 150)
    @nativeFunction(0xAC12F678, 660)
    @U32 sceKernelGetUidmanCB() { return this.uidManager.getAddress(); }

    @nativeFunction(0xFEFC8666, 100)
    @nativeFunction(0x034129FB, 660)
    @U32 sceKernelCreateUIDtype(@STRING name: string | null, @I32 size: number, @U32 table: number, @U32 metaTable: number, @U32 output: number) {
        return this.uidManager.create('Basic', name, size, table, metaTable, output);
    }

    @nativeFunction(0xAD09C397, 100)
    @nativeFunction(0xD222DAA7, 660)
    @U32 sceKernelCreateUIDtypeInherit(@STRING parent: string | null, @STRING name: string | null, @I32 size: number,
        @U32 table: number, @U32 metaTable: number, @U32 output: number) {
        return this.uidManager.create(parent, name, size, table, metaTable, output);
    }

    @nativeFunction(0xD1BAB054, 100)
    @nativeFunction(0x1ECAB5C4, 660)
    @U32 sceKernelDeleteUIDtype(@U32 address: number) { return this.uidManager.delete(address); }

    @nativeFunction(0x89A74008, 150)
    @nativeFunction(0x0A34C078, 660)
    @U32 sceKernelCreateUID(@U32 type: number, @STRING name: string | null, @U32 attributes: number,
        @U32 output: number, @CPUSTATE state: CpuState) {
        return this.uidManager.createObject(type, name, attributes, output, state);
    }

    @nativeFunction(0xCF4DE78C, 100)
    @nativeFunction(0x523E300A, 395)
    @nativeFunction(0xD7E24299, 500)
    @nativeFunction(0xF5780DAA, 600)
    @nativeFunction(0x3DE3C6DF, 630)
    @nativeFunction(0xC90B0992, 660)
    @U32 sceKernelGetUIDcontrolBlock(@U32 uid: number, @U32 output: number) {
        return this.uidManager.getControlBlock(uid, output);
    }

    @nativeFunction(0x41FFC7F9, 100)
    @nativeFunction(0x44BDF332, 660)
    @U32 sceKernelGetUIDcontrolBlockWithType(@U32 uid: number, @U32 type: number, @U32 output: number) {
        return this.uidManager.getControlBlock(uid, output, type);
    }

    @nativeFunction(0x2E3402CC, 100)
    @nativeFunction(0xA7622297, 660)
    @U32 sceKernelRenameUID(@U32 uid: number, @STRING name: string | null) {
        return this.uidManager.rename(uid, name);
    }

    @nativeFunction(0x8F20C4C0, 100)
    @nativeFunction(0x361F0F88, 660)
    @U32 sceKernelDeleteUID(@U32 uid: number, @CPUSTATE state: CpuState) {
        return this.uidManager.deleteObject(uid, state);
    }

    @nativeFunction(0x235C2646, 660)
    @U32 sceKernelCallUIDObjCommonFunction(@U32 address: number, @U32 type: number, @U32 method: number,
        @U32 argumentList: number, @CPUSTATE state: CpuState) {
        return this.uidManager.callCommon(address, type, method, argumentList, state);
    }
}

registerStateTypes('hle.sysmem', {KernelHeap, KernelUidTypes});
