import type {EmulatorContext} from '../../emu/context';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {MemoryPartition, OutOfMemoryError} from './memory';

const controlBlockBytes = 36;
const typeRecordBytes = controlBlockBytes + 32;
const managerRecordBytes = 16;

interface UidType {
    address: number;
    meta: number;
    childSize: number;
    parent?: UidType;
    allocation?: MemoryPartition;
}

export class KernelUidTypes {
    private readonly types = new Map<string, UidType>();
    private manager?: MemoryPartition;
    private generation = 1;

    constructor(private context: EmulatorContext) {}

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
        memory.sw(address + 12, (address << 5) | ((this.generation++ & 63) << 1) | 1);
        memory.sw(address + 16, address + controlBlockBytes);
        memory.sw(address + 20, childSize | (size << 8));
        memory.sw(address + 24, 0);
        memory.sw(address + 28, parent);
        memory.sw(address + 32, methods);
        for (let index = 0; index < 32; index++) memory.sb(address + controlBlockBytes + index, name.charCodeAt(index) || 0);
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
        if (this.types.has(name)) return Errors.ERROR_KERNEL_UIDTYPE_ALREADY_EXISTS;
        const parent = this.types.get(parentName);
        if (!parent) return Errors.ERROR_KERNEL_UIDTYPE_NOT_FOUND;
        const childSize = parent.childSize + Math.ceil(size / 4);
        if (size < 0 || childSize > 255) return Errors.ERROR_KERNEL_ILLEGAL_SIZE;
        if (name.length > 27) return Errors.ERROR_KERNEL_NO_MEMORY;
        const allocation = this.allocate(typeRecordBytes * 2);
        if (!allocation) return Errors.ERROR_KERNEL_NO_MEMORY;
        const address = allocation.low, meta = address + typeRecordBytes;
        this.writeType(address, name, meta, parent.address, childSize, parent.childSize, methods);
        this.writeType(meta, 'Meta' + name, this.types.get('Root')!.meta, parent.meta, 6, 0, metaMethods);
        this.types.set(name, {address, meta, childSize, parent, allocation});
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
            for (let word = type.allocation.low; word < type.allocation.high; word += 4) memory.sw(word, 0);
            type.allocation.deallocate();
            return 0;
        }
        return Errors.ERROR_KERNEL_UIDTYPE_NOT_FOUND;
    }
}
