import type {EmulatorContext} from '../../emu/context';
import type {CpuState} from '../../core/cpu/cpu_core';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {MemoryPartition, OutOfMemoryError} from './memory';

const controlBlockBytes = 36;
const typeRecordBytes = controlBlockBytes + 32;
const managerRecordBytes = 16;
const uidInitialize = 0xD310D2D9;
const uidDelete = 0x87089863;

interface UidType {
    address: number;
    meta: number;
    childSize: number;
    parent?: UidType;
    allocation?: MemoryPartition;
    firstObject?: UidObject;
}

interface UidObject {
    allocation: MemoryPartition;
    type: UidType;
    uid: number;
    previous?: UidObject;
    next?: UidObject;
}

export class KernelUidTypes {
    private readonly types = new Map<string | number, UidType>();
    private uidObjects?: Map<number, UidObject>;
    private manager?: MemoryPartition;
    private generation = 1;

    constructor(private context: EmulatorContext) {}

    private get objects() { return this.uidObjects ??= new Map<number, UidObject>(); }

    private allocate(size: number) {
        try {
            return this.context.memoryManager.kernelPartition.allocateHigh(size, 'SceUidControlBlock', 4);
        } catch (error) {
            if (!(error instanceof OutOfMemoryError)) throw error;
        }
    }

    private writeType(address: number, name: string, meta: number, parent: number, childSize: number, size: number, methods: number) {
        const memory = this.context.memory;
        memory.sw(address, address);
        memory.sw(address + 4, address);
        memory.sw(address + 8, meta);
        memory.sw(address + 12, this.generateUid(address));
        memory.sw(address + 16, address + controlBlockBytes);
        memory.sw(address + 20, childSize | (size << 8));
        memory.sw(address + 24, 0);
        memory.sw(address + 28, parent);
        memory.sw(address + 32, methods);
        this.writeName(address + controlBlockBytes, name);
    }

    private generateUid(address: number) {
        return ((address << 5) | ((this.generation++ & 63) << 1) | 1) >>> 0;
    }

    private writeName(address: number, name: string) {
        const memory = this.context.memory;
        for (let index = 0; index < 31; index++) memory.sb(address + index, name.charCodeAt(index) || 0);
        memory.sb(address + 31, 0);
    }

    getAddress() {
        if (this.manager) return this.manager.low;
        const storage = this.allocate(managerRecordBytes + typeRecordBytes * 4);
        if (!storage) return 0;
        const address = storage.low;
        const root = address + managerRecordBytes, metaRoot = root + typeRecordBytes;
        const basic = metaRoot + typeRecordBytes, metaBasic = basic + typeRecordBytes;
        this.writeType(root, 'Root', metaRoot, 0, 6, 0, 0);
        this.writeType(metaRoot, 'MetaRoot', metaRoot, root, 6, 0, 0);
        this.writeType(basic, 'Basic', metaBasic, root, 7, 6, 0);
        this.writeType(metaBasic, 'MetaBasic', metaRoot, metaRoot, 6, 0, 0);
        const rootType = {address: root, meta: metaRoot, childSize: 6};
        this.types.set('Root', rootType);
        this.types.set('Basic', {address: basic, meta: metaBasic, childSize: 7, parent: rootType});
        const memory = this.context.memory;
        memory.sw(address, root);
        memory.sw(address + 4, metaRoot);
        memory.sw(address + 8, basic);
        memory.sw(metaRoot + 24, 1);
        this.manager = storage;
        this.refreshTypeList();
        return address;
    }

    private refreshTypeList() {
        const memory = this.context.memory;
        const root = this.types.get('Root')!.address;
        let next = root;
        for (const type of this.types.values()) {
            if (type.address === root) continue;
            memory.sw(type.address + 24, next);
            next = type.address;
        }
        memory.sw(root + 24, next);
        memory.sw(this.manager!.low + 12, this.generation);
    }

    create(parentName: string | null, name: string | null, size: number, methods: number, metaMethods: number, output: number) {
        if (parentName === null || name === null) return Errors.ERROR_ERROR;
        const memory = this.context.memory;
        if (!output || (output & 3) || !memory.isValidRange(output, 4)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if ((methods && ((methods & 3) || !memory.isValidRange(methods, 8))) ||
            (metaMethods && ((metaMethods & 3) || !memory.isValidRange(metaMethods, 8)))) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (!this.getAddress()) return Errors.ERROR_KERNEL_NO_MEMORY;
        if (this.findTypeByName(name)) return Errors.ERROR_KERNEL_UIDTYPE_ALREADY_EXISTS;
        const parent = this.findTypeByName(parentName);
        if (!parent) return Errors.ERROR_KERNEL_UIDTYPE_NOT_FOUND;
        const childSize = parent.childSize + Math.ceil(size / 4);
        if (size < 0 || childSize > 255) return Errors.ERROR_KERNEL_ILLEGAL_SIZE;
        if (name.length > 27) return Errors.ERROR_KERNEL_NO_MEMORY;
        const allocation = this.allocate(typeRecordBytes * 2);
        if (!allocation) return Errors.ERROR_KERNEL_NO_MEMORY;
        const address = allocation.low, meta = address + typeRecordBytes;
        this.writeType(address, name, meta, parent.address, childSize, parent.childSize, methods);
        this.writeType(meta, 'Meta' + name, this.types.get('Root')!.meta, parent.meta, 6, 0, metaMethods);
        this.types.set(address, {address, meta, childSize, parent, allocation});
        memory.sw(parent.meta + 24, memory.lwu(parent.meta + 24) + 1);
        this.refreshTypeList();
        memory.sw(output, address);
        return 0;
    }

    delete(address: number) {
        for (const [name, type] of this.types) {
            if (type.address !== address) continue;
            const memory = this.context.memory;
            if (!type.allocation || !type.parent || memory.lwu(type.meta + 24) !== 0 || memory.lwu(address) !== address) {
                return Errors.ERROR_KERNEL_UIDTYPE_NOT_EMPTY;
            }
            const parentCount = type.parent.meta + 24;
            memory.sw(parentCount, memory.lwu(parentCount) - 1);
            this.types.delete(name);
            this.refreshTypeList();
            this.clearAndFree(type.allocation);
            return 0;
        }
        return Errors.ERROR_KERNEL_UIDTYPE_NOT_FOUND;
    }

    private findType(address: number) {
        for (const type of this.types.values()) if (type.address === address) return type;
    }

    private findTypeByName(name: string) {
        const memory = this.context.memory;
        for (const type of this.types.values()) {
            if (memory.readStringz(type.address + controlBlockBytes) === name) return type;
        }
    }

    private clearAndFree(allocation: MemoryPartition) {
        for (let address = allocation.low; address < allocation.high; address += 4) this.context.memory.sw(address, 0);
        allocation.deallocate();
    }

    createObject(typeAddress: number, name: string | null, attributes: number, output: number, state: CpuState) {
        if (!typeAddress || name === null) return Errors.ERROR_ERROR;
        const memory = this.context.memory;
        if (!output || (output & 3) || !memory.isValidRange(output, 4)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        memory.sw(output, 0);
        const type = this.findType(typeAddress);
        if (!type) return Errors.ERROR_KERNEL_UIDTYPE_NOT_FOUND;
        const objectBytes = type.childSize * 4;
        const allocation = this.allocate(objectBytes + 32);
        if (!allocation) return Errors.ERROR_KERNEL_NO_MEMORY;
        const address = allocation.low;
        for (let offset = 0; offset < objectBytes; offset += 4) memory.sw(address + offset, 0);
        const uid = this.generateUid(address);
        const next = type.firstObject;
        const nextAddress = next?.allocation.low ?? typeAddress;
        const object: UidObject = {allocation, type, uid, next};
        if (next) next.previous = object;
        type.firstObject = object;
        this.objects.set(address, object);
        memory.sw(address, typeAddress);
        memory.sw(address + 4, nextAddress);
        memory.sw(address + 8, typeAddress);
        memory.sw(address + 12, uid);
        memory.sw(address + 16, address + objectBytes);
        memory.sw(address + 20, type.childSize | (memory.lbu(typeAddress + 21) << 8) | ((attributes & 0xFF) << 16));
        memory.sw(typeAddress + 4, address);
        memory.sw(nextAddress, address);
        memory.sw(this.manager!.low + 12, this.generation);
        this.writeName(address + objectBytes, name);
        memory.sw(output, address);
        this.invoke(object, type, uidInitialize, 0, state);
        return 0;
    }

    private locate(uid: number) {
        if ((uid & 0x80000001) !== 1) return 0;
        const address = (0x88000000 | ((uid >>> 7) << 2)) >>> 0;
        let known = this.objects.has(address);
        if (!known) {
            for (const type of this.types.values()) {
                if (type.address !== address && type.meta !== address) continue;
                known = true;
                break;
            }
        }
        return known && this.context.memory.lwu(address + 12) === uid ? address : 0;
    }

    getControlBlock(uid: number, output: number, type?: number) {
        const address = this.locate(uid);
        if (!address) return Errors.ERROR_KERNEL_UNKNOWN_UID;
        const memory = this.context.memory;
        if (type !== undefined && memory.lwu(address + 8) !== type) return Errors.ERROR_KERNEL_UNMATCH_TYPE_UID;
        if (!output || (output & 3) || !memory.isValidRange(output, 4)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
        memory.sw(output, address);
        return 0;
    }

    rename(uid: number, name: string | null) {
        const address = this.locate(uid);
        if (!address) return Errors.ERROR_KERNEL_UNKNOWN_UID;
        if (name === null) return Errors.ERROR_ERROR;
        const object = this.objects.get(address);
        this.writeName(address + (object ? object.type.childSize * 4 : controlBlockBytes), name);
        return 0;
    }

    deleteObject(uid: number, state: CpuState) {
        const object = this.objects.get(this.locate(uid));
        if (!object) return Errors.ERROR_KERNEL_UNKNOWN_UID;
        return this.invoke(object, object.type, uidDelete, 0, state);
    }

    callCommon(address: number, typeAddress: number, method: number, argumentList: number, state: CpuState) {
        const object = this.objects.get(address);
        if (!object) return Errors.ERROR_KERNEL_UNKNOWN_UID;
        let type: UidType | undefined = object.type;
        while (type && type.address !== typeAddress) type = type.parent;
        if (!type) return Errors.ERROR_KERNEL_UNMATCH_TYPE_UID;
        if (!type.parent) return Errors.ERROR_KERNEL_NOT_FOUND_FUNCTION_UID;
        return this.invoke(object, type.parent, method, argumentList, state);
    }

    private invoke(object: UidObject, type: UidType | undefined, method: number, argumentList: number, state: CpuState) {
        const memory = this.context.memory;
        for (let current = type; current; current = current.parent) {
            const table = memory.lwu(current.address + 32);
            if (!table || (table & 3)) continue;
            for (let entry = table; memory.isValidRange(entry, 8); entry += 8) {
                const callback = memory.lwu(entry + 4);
                if (!callback) break;
                if (memory.lwu(entry) !== method) continue;
                if ((callback & 3) || !memory.isValidRange(callback, 4)) return Errors.ERROR_KERNEL_ILLEGAL_ADDR;
                const manager = this.context.moduleManager;
                const module = manager.findGuestModuleIdBySegment(callback);
                const gp = module === undefined ? undefined : manager.getGuestModule(module)?.moduleInfo.gp;
                return this.context.interop.execute(state, callback, [object.allocation.low, current.address, method, argumentList], gp);
            }
        }
        if (method === uidInitialize) return object.uid;
        if (method !== uidDelete) return Errors.ERROR_KERNEL_NOT_FOUND_FUNCTION_UID;
        const {allocation, type: owner, previous, next} = object;
        if (previous) previous.next = next;
        else owner.firstObject = next;
        if (next) next.previous = previous;
        memory.sw((previous?.allocation.low ?? owner.address) + 4, next?.allocation.low ?? owner.address);
        memory.sw(next?.allocation.low ?? owner.address, previous?.allocation.low ?? owner.address);
        this.objects.delete(allocation.low);
        this.clearAndFree(allocation);
        return 0;
    }
}
