import {logger, sprintf} from "../global/utils";
import {
    Struct,
    StructArray,
    StructStructStringz,
    StructUInt16, StructUInt32, StructUInt8
} from "../global/struct";
import {Stream} from "../global/stream";
import {MathUtils} from "../global/math";
import {Memory} from "../core/memory";
import {
    ElfLoader,
    ElfHeader,
    ElfPspModuleNids,
    ElfProgramHeaderFlags, ElfProgramHeaderType, ElfReloc, ElfRelocType,
    ElfProgramHeader,
    ElfSectionHeader,
    ElfSectionHeaderFlags,
    ElfSectionHeaderType, ElfType
} from "../format/elf";
import {MipsAssembler} from "../core/cpu/cpu_assembler";
import {ElfDwarfLoader, ElfSymbol} from "../format/elf_dwarf";
import {memoryBlockAlignment, MemoryManager, MemoryPartition, OutOfMemoryError} from "./manager/memory";
import {ModuleManager} from "./manager/module";
import {CpuState, NativeFunction, SyscallManager} from "../core/cpu/cpu_core";
import {Instruction} from "../core/cpu/cpu_instruction";
import {ModuleKnownFunctionNamesDatabase} from "./pspmodules_database";
import {ISymbol, ISymbolLookup} from "../emu/context";
import {registerStateTypes} from "../global/state_callback";
import {createUnlinkedImport} from "./unlinked_import";
import {SceKernelErrors} from "./SceKernelErrors";

const console = logger.named('elf.psp');

// http://hitmen.c02.at/files/yapspd/psp_doc/chap26.html
// 26.2.2.8
export class ElfPspModuleInfo extends Struct {
	@StructUInt16 moduleAtributes: number = 0
    @StructUInt16 moduleVersion: number = 0
	@StructStructStringz(28) name: string = ''
	@StructUInt32 gp: number = 0
    @StructUInt32 exportsStart: number = 0
    @StructUInt32 exportsEnd: number = 0
    @StructUInt32 importsStart: number = 0
    @StructUInt32 importsEnd: number = 0
    pc: number = 0
}

export class ElfPspModuleImport extends Struct {
	@StructUInt32 nameOffset: number = 0
    @StructUInt16 version: number = 0
    @StructUInt16 flags: number = 0
    @StructUInt8 entrySize: number = 0
    @StructUInt8 variableCount: number = 0
    @StructUInt16 functionCount: number = 0
    @StructUInt32 nidAddress: number = 0
    @StructUInt32 callAddress: number = 0

    name: string = ''
}

export class ElfPspModuleExport extends Struct {
    @StructUInt32 nameOffset: number = 0
	@StructUInt16 version: number = 0
	@StructUInt16 flags: number = 0
	@StructUInt8 entrySize: number = 0
    @StructUInt8 variableCount: number = 0
    @StructUInt16 functionCount: number = 0
    @StructUInt32 exports: number = 0

    name: string = ''
}

export const enum ElfPspModuleInfoAtributesEnum {
	UserMode = 0x0000,
	MemoryStick = 0x0200,
	UsbWlan = 0x0400,
	KernelMode = 0x1000,
	PrivilegeMask = 0x1e00,
}

export class KernelModuleInUserLoadError extends Error { }

export const enum PspModuleState { Loaded, Starting, Started, Stopping, Stopped, Unloading }
export type PspModulePlacement = 'root' | 'low' | 'high';

export class PspModuleLoadError extends Error {
    constructor(readonly code: SceKernelErrors) { super(`PSP module load failed (0x${code.toString(16)})`); }
}
const moduleControlStates = [3, 4, 5, 6, 7, 6];
const kernelModuleDescriptorSize = 228;

interface GuestFunctionImport {
    library: string;
    nid: number;
    address: number;
    fallback: number;
    target: number;
}

interface VariableReference {
    address: number;
    type: ElfRelocType;
    original: number;
    signedLow: number;
}

interface GuestVariableImport {
    library: string;
    nid: number;
    references: VariableReference[];
    target: number;
}

interface GuestResidentLibrary {
    address: number;
    name: string;
    entry: ElfPspModuleExport;
}

function relocateVariable(ref: VariableReference, target: number) {
    if (ref.type === ElfRelocType.Mips32) return (ref.original + target) >>> 0;
    // The low instruction adds a signed immediate. Carry into LUI when bit 15 is set.
    const offset = ref.type === ElfRelocType.MipsHi16 ? (target + ref.signedLow + 0x8000) >>> 16 : target;
    return ((ref.original & 0xffff0000) | ((ref.original + offset) & 0xffff)) >>> 0;
}
	
class InstructionReader {
	constructor(private memory: Memory) {
	}

	read(address: number) {
		return new Instruction(address, this.memory.readUInt32(address));
	}

	write(address: number, instruction: Instruction) {
		this.memory.writeInt32(address, instruction.IDATA);
	}
}

export class PspElfLoader implements ISymbolLookup {
    private static readonly assembler = new MipsAssembler();
    // @ts-ignore
    private elfLoader: ElfLoader;
    // @ts-ignore
    moduleInfo: ElfPspModuleInfo;
	baseAddress: number = 0;
    // @ts-ignore
	partition: MemoryPartition;
    // @ts-ignore
	elfDwarfLoader: ElfDwarfLoader;
    private readonly importSyscalls: number[] = [];
    private readonly systemExports = new Map<number, number>();
    private readonly guestFunctionExports = new Map<string, Map<number, number>>();
    private readonly guestFunctionImports: GuestFunctionImport[] = [];
    private readonly guestVariableExports = new Map<string, Map<number, number>>();
    private readonly guestVariableImports: GuestVariableImport[] = [];
    private residentLibraries?: GuestResidentLibrary[];
    state = PspModuleState.Loaded;
    secondaryId?: number;
    private kernelDescriptor?: MemoryPartition;
    private externalMemoryBlock?: MemoryPartition;

	constructor(private memory: Memory, private memoryManager: MemoryManager, private moduleManager: ModuleManager, private syscallManager: SyscallManager,
                private reportUnresolvedImports = true) {
    }

	load(stream: Stream, placement: PspModulePlacement = 'root', userOnly = false) {
		this.elfLoader = ElfLoader.fromStream(stream);
		this.allocateMemory(placement, userOnly);
		try {
			return this.loadModule(userOnly);
		} catch (error) {
			this.release();
			throw error;
		}
	}

    loadToBlock(stream: Stream, blockId: number, fromTop: boolean, dataPartition: number) {
        const block = this.memoryManager.memoryBlocks.get(blockId);
        if (!block?.guestAllocation || !block.allocated) throw new PspModuleLoadError(SceKernelErrors.ERROR_KERNEL_UNKNOWN_UID);
        this.elfLoader = ElfLoader.fromStream(stream);
        if (this.elfLoader.header.type !== ElfType.Prx) throw new PspModuleLoadError(SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_PRX_TYPE);
        const {lowest, highest} = this.loadRegion();
        const extent = highest - lowest;
        const retainedSize = MathUtils.nextAligned(extent, memoryBlockAlignment);
        if (Math.max(retainedSize, stream.length) > block.size) throw new PspModuleLoadError(SceKernelErrors.ERROR_ERROR);

        const loadAddress = fromTop ? block.high - MathUtils.nextAligned(extent, 64) : block.low;
        const low = fromTop ? block.high - retainedSize : block.low;
        this.baseAddress = loadAddress - lowest;
        this.externalMemoryBlock = block;
        this.partition = new MemoryPartition('Elf', low, low + retainedSize, true, block);
        const previous = this.memory.readArrayBuffer(low, retainedSize);
        try {
            const id = this.loadModule(false, dataPartition);
            const remainder = this.memoryManager.separateMemoryBlock(blockId, fromTop, extent);
            return {id, remainder};
        } catch (error) {
            try {
                const id = this.moduleManager.getGuestModuleIds().find(id => this.moduleManager.getGuestModule(id) === this);
                if (id !== undefined) this.moduleManager.unregisterGuestModule(id);
                this.release();
            } finally {
                this.memory.writeBytes(low, previous);
            }
            throw error;
        }
    }

    private loadModule(userOnly: boolean, dataPartition = 0) {
        this.writeToMemory();
        this.relocateFromHeaders();
        this.readModuleInfo();
        const kernel = !!(this.moduleInfo.moduleAtributes & ElfPspModuleInfoAtributesEnum.KernelMode);
        if (userOnly && kernel) throw new KernelModuleInUserLoadError('Kernel module in a user module load');
        if (this.externalMemoryBlock) {
            const kernelPartition = this.memoryManager.kernelPartition;
            const data = this.memoryManager.memoryPartitionsUid[dataPartition];
            if (kernel !== (this.externalMemoryBlock.parent === kernelPartition) ||
                (dataPartition && (!data || kernel !== (data === kernelPartition)))) {
                throw new PspModuleLoadError(SceKernelErrors.ERROR_KERNEL_PARTITION_MISMATCH);
            }
            const entry = this.moduleInfo.pc;
            if (entry && entry !== 0xffffffff && ((entry & 3) || !this.containsRange(entry, 4))) {
                throw new PspModuleLoadError(SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_PRX_TYPE);
            }
        }
        this.readExports();
        if (this.moduleInfo.pc === 0) this.moduleInfo.pc = this.getLifecycleEntry(true);
        this.updateModuleImports();
        this.elfDwarfLoader = new ElfDwarfLoader();
        this.elfDwarfLoader.parseElfLoader(this.elfLoader);
        return this.moduleManager.registerGuestModule(this);
    }

    release() {
        for (const id of this.importSyscalls) this.syscallManager.unregister(id);
        this.importSyscalls.length = 0;
        this.releaseKernelDescriptor();
        if (!this.externalMemoryBlock) this.partition.deallocate();
    }

    get kernelDescriptorAddress() { return this.kernelDescriptor?.low ?? 0; }

    ensureKernelDescriptor(id: number) {
        if (this.kernelDescriptor) return this.kernelDescriptor.low;
        let descriptor: MemoryPartition;
        try {
            descriptor = this.memoryManager.kernelPartition.allocateHigh(kernelModuleDescriptorSize, 'SceModule', 64);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
        const info = this.moduleInfo;
        const layout = Stream.fromSize(kernelModuleDescriptorSize);
        layout.sliceFrom(4).writeUInt16(info.moduleAtributes).writeUInt16(info.moduleVersion).writeStringz(info.name.slice(0, 27));
        const block = this.externalMemoryBlock ?? this.partition;
        const partitionId = block.guestAllocation?.partition ?? (block.root === this.memoryManager.kernelPartition ? 1 : 2);
        layout.sliceFrom(36).writeUInt16(this.kernelStatus).writeUInt16(0)
            .writeUInt32(this.secondaryId ?? 0).writeUInt32(id).writeUInt32(0)
            .writeUInt32(this.memoryManager.getMemoryBlockId(block) ?? 0)
            .writeUInt32(partitionId).writeUInt32(partitionId)
            .writeUInt32(info.exportsStart).writeUInt32(info.exportsEnd - info.exportsStart)
            .writeUInt32(info.importsStart).writeUInt32(info.importsEnd - info.importsStart)
            .writeUInt32(this.systemExports.get(ElfPspModuleNids.MODULE_START) ?? 0)
            .writeUInt32(this.systemExports.get(ElfPspModuleNids.MODULE_STOP) ?? 0)
            .writeUInt32(this.systemExports.get(ElfPspModuleNids.MODULE_BOOTSTART) ?? 0)
            .writeUInt32(this.systemExports.get(ElfPspModuleNids.MODULE_REBOOT_BEFORE) ?? 0)
            .writeUInt32(0).writeUInt32(info.pc).writeUInt32(info.gp)
            .writeUInt32(this.textAddress).writeUInt32(this.textSize).writeUInt32(this.dataSize).writeUInt32(this.bssSize);
        const segments = this.segments.slice(0, 4);
        layout.sliceFrom(124).writeUInt8(segments.length);
        segments.forEach((segment, index) => {
            layout.sliceFrom(128 + index * 4).writeUInt32(segment.address);
            layout.sliceFrom(144 + index * 4).writeUInt32(segment.size);
            layout.sliceFrom(160 + index * 4).writeUInt32(segment.alignment);
        });
        const defaults = layout.sliceFrom(176);
        for (const options of [this.getLifecycleThreadParameters(true), this.getLifecycleThreadParameters(false), undefined]) {
            defaults.writeInt32(options?.priority ?? -1).writeInt32(options?.stackSize ?? -1).writeInt32(options?.attributes ?? -1);
        }
        for (let offset = 0; offset < kernelModuleDescriptorSize; offset += 4) {
            this.memory.writeInt32(descriptor.low + offset, layout.readInt32());
        }
        this.kernelDescriptor = descriptor;
        return descriptor.low;
    }

    releaseKernelDescriptor() {
        const descriptor = this.kernelDescriptor;
        if (!descriptor) return;
        for (let address = descriptor.low; address < descriptor.high; address += 4) this.memory.writeInt32(address, -1);
        descriptor.deallocate();
        this.kernelDescriptor = undefined;
    }

    setState(state: PspModuleState) {
        this.state = state;
        if (this.kernelDescriptor) this.memory.writeInt16(this.kernelDescriptor.low + 36, this.kernelStatus);
    }

    private get kernelStatus() {
        const user = (this.moduleInfo.moduleAtributes & ElfPspModuleInfoAtributesEnum.KernelMode) === 0;
        return moduleControlStates[this.state] | (user ? 0x100 : 0) | (this.externalMemoryBlock ? 0x1000 : 0);
    }

    clearUnloadedMemory() {
        const block = this.externalMemoryBlock;
        if (block && (!block.allocated || block.low > this.partition.low || block.high < this.partition.high)) return;
        const address = this.textAddress;
        const textSize = this.textSize;
        const dataSize = this.dataSize + this.bssSize;
        if (!address || (address & 3) || !this.containsRange(address, MathUtils.nextAligned(textSize, 4)) ||
            !this.containsRange(address + textSize, dataSize)) return;
        this.memory.getPointerU32Array(address, MathUtils.nextAligned(textSize, 4)).fill(0x0000004d); // break 1
        this.memory.memset(address + textSize, 0xff, dataSize);
    }

    get segments() {
        return this.elfLoader.programHeaders.filter(segment => segment.type === ElfProgramHeaderType.Load)
            .map(segment => ({address: this.baseAddress + segment.virtualAddress, size: segment.memorySize, alignment: segment.alignment}));
    }

    get textAddress() {
        const text = this.elfLoader.sectionHeadersByName['.text'];
        if (text) return this.baseAddress + text.address;
        const segment = this.elfLoader.programHeaders.find(segment => segment.type === ElfProgramHeaderType.Load &&
            (segment.flags & ElfProgramHeaderFlags.Executable));
        return segment ? this.baseAddress + segment.virtualAddress : 0;
    }

    get textSize() {
        if (!this.elfLoader.sectionHeadersByName['.text']) {
            return this.elfLoader.programHeaders.reduce((size, segment) => size + (segment.type === ElfProgramHeaderType.Load &&
                (segment.flags & ElfProgramHeaderFlags.Executable) ? segment.fileSize : 0), 0);
        }
        return this.allocatedSectionSize(section => section.type !== ElfSectionHeaderType.MipsAbiFlags &&
            !(section.flags & (ElfSectionHeaderFlags.Write | ElfSectionHeaderFlags.Strings)));
    }

    get bssSize() { return this.allocatedSectionSize(section => section.name.startsWith('.bss')); }
    get dataSize() {
        return this.allocatedSectionSize(section => !!(section.flags & ElfSectionHeaderFlags.Write) &&
            !(section.flags & ElfSectionHeaderFlags.ProcessorMask) && !section.name.startsWith('.bss'));
    }

    private allocatedSectionSize(matches: (section: ElfSectionHeader) => boolean) {
        return this.elfLoader.sectionHeaders.reduce((size, section) =>
            size + ((section.flags & ElfSectionHeaderFlags.Allocate) && matches(section) ? section.size : 0), 0);
    }

	getSymbolAt(address: number): ISymbol | null {
		return this.elfDwarfLoader.getSymbolAt(address);
	}

	private readModuleInfo() {
		const section = this.elfLoader.sectionHeadersByName['.rodata.sceModuleInfo'];
		const segment = this.elfLoader.programHeaders.find(segment => segment.type === ElfProgramHeaderType.Load);
		const offset = section?.address ?? (segment ? segment.virtualAddress + (segment.psysicalAddress & 0x7fffffff) - segment.offset : -1);
		const address = this.baseAddress + offset;
		const size = ElfPspModuleInfo.struct.length;
		if (offset < 0 || !this.containsRange(address, size)) throw new Error('Invalid PSP module info address');
		this.moduleInfo = ElfPspModuleInfo.struct.read(this.memory.getPointerStream(address, size)!);
		const entry = this.elfLoader.header.entryPoint;
		this.moduleInfo.pc = entry === 0xffffffff ? entry : this.baseAddress + entry;
	}

    private containsRange(address: number, size: number) {
        return address >= this.partition.low && address + size <= this.partition.high;
    }

    private *exportEntries() {
        const {exportsStart, exportsEnd} = this.moduleInfo;
        const headerSize = ElfPspModuleExport.struct.length;
        for (let address = exportsStart; address < exportsEnd;) {
            const headerAddress = address;
            if (!this.containsRange(address, headerSize)) throw new Error('Invalid PSP export header');
            const entry = ElfPspModuleExport.struct.read(this.memory.getPointerStream(address, headerSize)!);
            const size = entry.entrySize * 4;
            if (size < headerSize || address + size > exportsEnd) throw new Error('Invalid PSP export size');
            // Five-word export entries extend the original byte count to 16 bits.
            if (size > headerSize) entry.variableCount = Math.max(entry.variableCount, this.memory.readUInt16(address + headerSize));
            address += size;
            const system = (entry.flags & 0x8000) !== 0;
            const libraryName = !system && entry.nameOffset && this.containsRange(entry.nameOffset, 1)
                ? this.memory.readStringz(entry.nameOffset) : undefined;
            if (!system && !libraryName) continue;
            const count = entry.functionCount + entry.variableCount;
            if (!count) continue;
            if (!this.containsRange(entry.exports, count * 8)) throw new Error('Invalid PSP export table');
            yield {headerAddress, entry, libraryName, system, count};
        }
    }

    private readExports() {
        const libraries = this.residentLibraries = [] as GuestResidentLibrary[];
        for (const {headerAddress, entry, libraryName, system, count} of this.exportEntries()) {
            if (libraryName) libraries.push({address: headerAddress, entry, name: libraryName});
            for (let index = 0; index < count; index++) {
                const nid = this.memory.readUInt32(entry.exports + index * 4);
                const value = this.memory.readUInt32(entry.exports + (count + index) * 4);
                if (system) this.systemExports.set(nid, value);
                else if (libraryName) {
                    const variable = index >= entry.functionCount;
                    if (!this.containsRange(value, variable ? 1 : 4) || (!variable && (value & 3))) continue;
                    const table = variable ? this.guestVariableExports : this.guestFunctionExports;
                    let exports = table.get(libraryName);
                    if (!exports) table.set(libraryName, exports = new Map());
                    exports.set(nid, value);
                }
            }
        }
    }

    getResidentLibraries() {
        if (this.residentLibraries) return this.residentLibraries;
        // Existing save states already contain the relocated entries in guest RAM.
        const libraries: GuestResidentLibrary[] = [];
        for (const {headerAddress, entry, libraryName} of this.exportEntries()) {
            if (libraryName) libraries.push({address: headerAddress, entry, name: libraryName});
        }
        return this.residentLibraries = libraries;
    }

    get hasGuestExports() { return !!this.guestFunctionExports?.size || !!this.guestVariableExports?.size; }

    getGuestFunction(library: string | null, nid: number) {
        const libraries = this.guestFunctionExports;
        if (library !== null) return libraries?.get(library)?.get(nid);
        if (!libraries) return;
        for (const exports of libraries.values()) {
            const target = exports.get(nid);
            if (target !== undefined) return target;
        }
    }

    getGuestVariable(library: string, nid: number) {
        return this.guestVariableExports?.get(library)?.get(nid);
    }

    restoreGuestLinkTargets() {
        // The main ELF is kept live for symbol lookup. Its cached targets must
        // follow the restored module table without rewriting guest-patched RAM.
        for (const stub of this.guestFunctionImports) {
            stub.target = this.moduleManager.findGuestFunction(stub.library, stub.nid) ?? 0;
        }
        for (const stub of this.guestVariableImports ?? []) {
            stub.target = this.moduleManager.findGuestVariable(stub.library, stub.nid) ?? 0;
        }
    }

    linkGuestImports() {
        let low = Infinity;
        let high = 0;
        for (const stub of this.guestFunctionImports ?? []) {
            const target = this.moduleManager.findGuestFunction(stub.library, stub.nid) ?? 0;
            if (stub.target === target) continue;
            const previousEntry = stub.target ? encodeGuestJump(stub.target) : RETURN_TO_CALLER;
            const previousDelay = stub.target ? 0 : stub.fallback;
            // Guest code can hook its own imports after the loader has initialized the stub.
            if (this.memory.readUInt32(stub.address) !== previousEntry ||
                this.memory.readUInt32(stub.address + 4) !== previousDelay) continue;
            this.memory.writeInt32(stub.address, target ? encodeGuestJump(target) : RETURN_TO_CALLER);
            this.memory.writeInt32(stub.address + 4, target ? 0 : stub.fallback);
            stub.target = target;
            low = Math.min(low, stub.address);
            high = Math.max(high, stub.address + 8);
        }
        for (const stub of this.guestVariableImports ?? []) {
            const target = this.moduleManager.findGuestVariable(stub.library, stub.nid) ?? 0;
            if (stub.target === target) continue;
            for (const ref of stub.references) {
                // Rebase from the original addend, preserving any subsequent guest edits.
                if (this.memory.readUInt32(ref.address) !== relocateVariable(ref, stub.target)) continue;
                this.memory.writeInt32(ref.address, relocateVariable(ref, target));
                low = Math.min(low, ref.address);
                high = Math.max(high, ref.address + 4);
            }
            stub.target = target;
        }
        if (high > low) this.moduleManager.context.threadManager?.invalidateGuestCode(low, high);
    }

    getLifecycleEntry(starting: boolean) {
        const entry = this.systemExports.get(starting ? ElfPspModuleNids.MODULE_START : ElfPspModuleNids.MODULE_STOP);
        if (entry && entry !== 0xffffffff) return entry;
        return starting ? this.moduleInfo.pc : 0;
    }

    getLifecycleThreadParameters(starting: boolean) {
        const nid = starting ? ElfPspModuleNids.MODULE_START_THREAD_PARAMETER : ElfPspModuleNids.MODULE_STOP_THREAD_PARAMETER;
        const address = this.systemExports.get(nid);
        if (!address || !this.containsRange(address, 16) || this.memory.readUInt32(address) !== 3) return undefined;
        return {
            priority: this.memory.readUInt32(address + 4),
            stackSize: this.memory.readUInt32(address + 8),
            attributes: this.memory.readUInt32(address + 12),
        };
    }

    private loadRegion() {
        let lowest = 0xFFFFFFFF;
        let highest = 0;
        this.elfLoader.sectionHeaders.filter(section => ((section.flags & ElfSectionHeaderFlags.Allocate) != 0)).forEach(section => {
			lowest = Math.min(lowest, section.address);
			highest = Math.max(highest, section.address + section.size);
		});

		const segments = this.elfLoader.programHeaders.filter(program => program.type === ElfProgramHeaderType.Load);
		segments.forEach(program => {
			lowest = Math.min(lowest, program.virtualAddress);
			highest = Math.max(highest, program.virtualAddress + program.memorySize);
		});

        if (highest <= lowest) throw new Error('Empty PSP load region');
        return {lowest, highest, segments};
    }

	private allocateMemory(placement: PspModulePlacement, userOnly: boolean) {
        const {lowest, highest, segments} = this.loadRegion();
        // The first load segment marks kernel PRXs in the high bit of p_paddr.
        // The remaining bits still locate the module information in the file.
        const kernel = placement !== 'root' && !!(segments[0]?.psysicalAddress & 0x80000000);
        if (kernel && userOnly) throw new KernelModuleInUserLoadError('Kernel load segment in a user module load');
        const memory = kernel ? this.memoryManager.kernelPartition : this.memoryManager.userPartition;
        if (!this.elfLoader.needsRelocation) {
            this.partition = memory.allocateSet(highest - lowest, lowest, 'Elf');
            return;
        }

        const root = placement === 'root';
        const size = root ? highest - lowest : MathUtils.nextAligned(highest - lowest, 0x100);
        const alignment = Math.max(root ? 0x1000 : 0x100, ...segments.map(segment => segment.alignment));
        const free = memory.nonAllocatedPartitions;
        const fromTop = placement === 'high';
        if (fromTop) free.reverse();
        for (const range of free) {
            const address = fromTop ? Math.floor((range.high - size) / alignment) * alignment : MathUtils.nextAligned(range.low, alignment);
            if (address < range.low || address + size > range.high) continue;
            this.baseAddress = address - lowest;
            this.partition = memory.allocateSet(size, address, 'Elf');
            return;
        }
        throw new OutOfMemoryError('No space for the PSP module');
    }

    private relocateFromHeaders() {
        const {programHeaders, sectionHeaders, stream} = this.elfLoader;
        const packed = programHeaders.findIndex(header => header.type === ElfProgramHeaderType.Reloc2);
        if (packed >= 0) {
            this.relocatePacked(packed);
            return;
        }
        const segments = programHeaders.filter(header => header.type === ElfProgramHeaderType.Reloc1);
        const entrySize = ElfReloc.struct.length;
        if (segments.length) {
            // Some PRXs describe the same relocation table in both headers.
            for (const {offset, fileSize} of segments) {
                if (offset + fileSize > stream.length || fileSize % entrySize) throw new Error('Invalid PSP relocation segment');
                const relocs = StructArray(ElfReloc.struct, fileSize / entrySize).read(stream.sliceWithLength(offset, fileSize));
                this.relocateRelocs(relocs);
            }
            return;
        }

        for (const section of sectionHeaders) {
            switch (section.type) {
                case ElfSectionHeaderType.Relocation: {
                    // Fixed-address executables can retain the linker's SHT_REL tables.
                    // Relocations for non-loaded sections (e.g. debug info) are also inert.
                    if (!this.elfLoader.needsRelocation) break;
                    const target = sectionHeaders[section.info];
                    if (target && !(target.flags & ElfSectionHeaderFlags.Allocate)) break;
                    console.error('Unsupported ELF relocation for section', target?.name || section.info);
                    break;
                }
                case ElfSectionHeaderType.PrxRelocation:
                    this.relocateRelocs(StructArray(ElfReloc.struct, section.stream.length / entrySize).read(section.stream));
                    break;
                case ElfSectionHeaderType.PrxRelocation_FW5:
                    throw new Error('Not implemented ElfSectionHeader.Type.PrxRelocation_FW5');
            }
        }
    }

    private relocatePacked(index: number) {
        const {programHeaders, stream} = this.elfLoader;
        const {offset, fileSize} = programHeaders[index];
        if (fileSize < 6 || offset + fileSize > stream.length) throw new Error('Invalid packed PSP relocation segment');
        const commands = stream.sliceWithLength(offset, fileSize);
        commands.position = 2;
        const flagBits = commands.readUInt8();
        const typeBits = commands.readUInt8();
        const segmentBits = Math.max(1, Math.ceil(Math.log2(index)));
        const typeShift = flagBits + segmentBits;
        const deltaShift = typeShift + typeBits;
        if (deltaShift > 16) throw new Error('Invalid packed PSP relocation fields');
        const readTable = () => {
            const length = commands.clone().readUInt8();
            if (!length || length > commands.available) throw new Error('Invalid packed PSP relocation table');
            return commands.readBytes(length);
        };
        const flags = readTable();
        const types = readTable();
        const flagMask = (1 << flagBits) - 1;
        const segmentMask = (1 << segmentBits) - 1;
        const typeMask = (1 << typeBits) - 1;
        let destinationSegment = 0;
        let destinationOffset = 0;
        let lowImmediate = 0;
        let previousType = -1;
        while (commands.available) {
            const command = commands.readUInt16();
            const flag = flags[command & flagMask];
            const type = types[(command >>> typeShift) & typeMask];
            const segment = (command >>> flagBits) & segmentMask;
            if (flag === undefined || type === undefined) throw new Error('Invalid packed PSP relocation table index');
            const offsetEncoding = flag & 6;
            if (!(flag & 1)) {
                destinationSegment = segment;
                if (offsetEncoding === 0) destinationOffset = command >>> typeShift;
                else if (offsetEncoding === 4) destinationOffset = commands.readUInt32();
                else throw new Error('Invalid packed PSP relocation base');
                continue;
            }

            const delta = (command << 16 >> 16) >> deltaShift;
            switch (offsetEncoding) {
                case 0: destinationOffset += delta; break;
                case 2: destinationOffset += (delta << 16) | commands.readUInt16(); break;
                case 4: destinationOffset = commands.readUInt32(); break;
                default: throw new Error('Invalid packed PSP relocation offset');
            }

            switch (flag & 0x38) {
                case 0: lowImmediate = 0; break;
                // Consecutive HI16 entries can share a signed low half.
                case 8: if (previousType !== 4) lowImmediate = 0; break;
                case 16: lowImmediate = commands.readInt16(); break;
                default: throw new Error('Invalid packed PSP relocation low immediate');
            }
            previousType = type;
            const destination = programHeaders[destinationSegment];
            const target = programHeaders[segment];
            if (destination?.type !== ElfProgramHeaderType.Load || target?.type !== ElfProgramHeaderType.Load ||
                destinationOffset < 0 || destinationOffset + 4 > destination.memorySize || (destinationOffset & 3)) {
                throw new Error('Packed PSP relocation points outside a load segment');
            }
            if (type === 0) continue;

            const address = this.baseAddress + destination.virtualAddress + destinationOffset;
            const targetBase = this.baseAddress + target.virtualAddress;
            const word = this.memory.readUInt32(address);
            let relocated: number;
            switch (type) {
                case 1:
                case 5: relocated = (word & 0xffff0000) | ((word + targetBase) & 0xffff); break;
                case 2: relocated = word + targetBase; break;
                case 3:
                case 6:
                case 7: {
                    const opcode = type === 6 ? 0x08000000 : type === 7 ? 0x0c000000 : (word & 0xfc000000);
                    relocated = opcode | ((word + (targetBase >>> 2)) & 0x03ffffff);
                    break;
                }
                case 4:
                    relocated = (word & 0xffff0000) | (((word << 16) + lowImmediate + targetBase + 0x8000) >>> 16);
                    break;
                default: throw new Error(`Unsupported packed PSP relocation type ${type}`);
            }
            this.memory.writeInt32(address, relocated);
        }
    }

	private relocateRelocs(relocs: ElfReloc[]) {
		const baseAddress = this.baseAddress;
		let hiValue: number = 0;
		let deferredHi16: number[] = [];
		const instructionReader = new InstructionReader(this.memory);

		for (let index = 0; index < relocs.length; index++) {
			const reloc = relocs[index];
			if (reloc.type == ElfRelocType.StopRelocation) break;

			const pointerBaseOffset = this.elfLoader.programHeaders[reloc.pointerSectionHeaderBase].virtualAddress;
			const pointeeBaseOffset = this.elfLoader.programHeaders[reloc.pointeeSectionHeaderBase].virtualAddress;

			// Address of data to relocate
            const RelocatedPointerAddress = (baseAddress + reloc.pointerAddress + pointerBaseOffset);
            if (this.externalMemoryBlock && (!this.containsRange(RelocatedPointerAddress, 4) || (RelocatedPointerAddress & 3))) {
                throw new Error('PSP relocation points outside the supplied memory block');
            }

			// Value of data to relocate
            const instruction = instructionReader.read(RelocatedPointerAddress);

			const S = baseAddress + pointeeBaseOffset;
			const GP_ADDR = (baseAddress + reloc.pointerAddress);
			const GP_OFFSET = GP_ADDR - (baseAddress & 0xFFFF0000);

			switch (reloc.type) {
				case ElfRelocType.None: break;
				case ElfRelocType.Mips16: instruction.u_imm16 += S; break;
				case ElfRelocType.Mips32: instruction.IDATA += S; break;
				case ElfRelocType.MipsRel32: throw ("Not implemented MipsRel32"); 
				case ElfRelocType.Mips26: instruction.jump_real = instruction.jump_real + S; break;
				case ElfRelocType.MipsHi16: hiValue = instruction.u_imm16; deferredHi16.push(RelocatedPointerAddress); break;
				case ElfRelocType.MipsLo16:
                    const A = instruction.u_imm16;

					instruction.u_imm16 = ((hiValue << 16) | (A & 0x0000FFFF)) + S;

					deferredHi16.forEach(data_addr2 => {
						const data2 = instructionReader.read(data_addr2);
						let result = ((data2.IDATA & 0x0000FFFF) << 16) + A + S;
						if ((A & 0x8000) != 0) result -= 0x10000;
                        if ((result & 0x8000) != 0) result += 0x10000;
                        data2.u_imm16 = (result >>> 16);
						instructionReader.write(data_addr2, data2);
					});

					deferredHi16 = [];
					break;
				case ElfRelocType.MipsGpRel16:
					break;
				default: throw (new Error(sprintf("RelocType %d not implemented", reloc.type)));
			}

			instructionReader.write(RelocatedPointerAddress, instruction);
		}
	}

    private writeToMemory() {
        const needsRelocate = this.elfLoader.needsRelocation;

        //const loadAddress = this.elfLoader.programHeaders[0].psysicalAddress;
        const loadAddress = this.baseAddress;

        console.info(sprintf("PspElfLoader: needsRelocate=%s, loadAddress=%08X", needsRelocate, loadAddress));
		//console.log(moduleInfo);

		this.elfLoader.programHeaders.filter(programHeader => (programHeader.type == 1)).forEach(programHeader => {
			const fileOffset = programHeader.offset
			const memOffset = this.baseAddress + programHeader.virtualAddress
			const fileSize = programHeader.fileSize
			const memSize = programHeader.memorySize
			if (fileOffset + fileSize > this.elfLoader.stream.length || fileSize > memSize) {
				throw new Error('Invalid PSP load segment');
			}

			this.elfLoader.stream.sliceWithLength(fileOffset, fileSize).copyTo(this.memory.getPointerStream(memOffset, fileSize)!)
			this.memory.memset(memOffset + fileSize, 0, memSize - fileSize)

			//this.getSectionHeaderMemoryStream
			console.info('Program Header: ', sprintf("%08X:%08X, %08X:%08X", fileOffset, fileSize, memOffset, memSize))
		});

		this.elfLoader.sectionHeaders.filter(sectionHeader => ((sectionHeader.flags & ElfSectionHeaderFlags.Allocate) != 0)).forEach(sectionHeader => {
			const low = loadAddress + sectionHeader.address;

			console.info('Section Header: ', sectionHeader, sprintf('LOW:%08X, SIZE:%08X', low, sectionHeader.size));

            //console.log(sectionHeader);
            switch (sectionHeader.type) {
				case ElfSectionHeaderType.NoBits:
					for (let n = 0; n < sectionHeader.size; n++) this.memory.writeInt8(low + n, 0);
					break;
				default:
					//console.log(sprintf('low: %08X type: %08X', low, sectionHeader.type));
					break;
                case ElfSectionHeaderType.ProgramBits:
                    const stream = sectionHeader.stream;
                    const length = stream.length;
					//console.log(sprintf('low: %08X, %08X, size: %08X', sectionHeader.address, low, stream.length));
                    this.memory.writeStream(low, stream);

                    break;
            }
		});

    }

    private updateModuleImports() {
        const moduleInfo = this.moduleInfo;
        console.log(moduleInfo);
        for (const {entry, variableTable} of this.importEntries()) {
            entry.name = this.memory.readStringz(entry.nameOffset)!;
            const imported = this.updateModuleFunctions(entry);
            if (variableTable && entry.variableCount) this.updateModuleVars(entry, variableTable);
            console.info('Imported: ', imported.name, imported.registeredNativeFunctions.map(i => i.name));
        }
    }

    private *importEntries() {
        const {moduleInfo} = this;
        const importsBytesSize = moduleInfo.importsEnd - moduleInfo.importsStart;
        if (!importsBytesSize) return;
        if (importsBytesSize < 0 || !this.containsRange(moduleInfo.importsStart, importsBytesSize)) {
            throw new Error('Invalid PSP import table');
        }
        const importsStream = this.memory.sliceWithBounds(moduleInfo.importsStart, moduleInfo.importsEnd);
        const headerSize = ElfPspModuleImport.struct.length;
        while (importsStream.available) {
            const start = importsStream.position;
            if (importsStream.available < headerSize) throw new Error('Invalid PSP import header');
            const entry = ElfPspModuleImport.struct.read(importsStream);
            const size = entry.entrySize * 4;
            if (size < headerSize || start + size > importsBytesSize) throw new Error('Invalid PSP import size');
            const variableTable = size > headerSize ? importsStream.readUInt32() : 0;
            importsStream.position = start + size;
            yield {entry, variableTable};
        }
    }

    findGuestImport(library: string, nid: number) {
        for (const {entry} of this.importEntries()) {
            if (!this.containsRange(entry.nameOffset, 1) || (entry.nidAddress & 3) || (entry.callAddress & 3) ||
                !this.containsRange(entry.nidAddress, entry.functionCount * 4) ||
                !this.containsRange(entry.callAddress, entry.functionCount * 8)) continue;
            const name = this.memory.getPointerStream(entry.nameOffset, this.partition.high - entry.nameOffset)!.readStringz(library.length + 1);
            if (name !== library) continue;
            for (let index = 0; index < entry.functionCount; index++) {
                if (this.memory.lwu(entry.nidAddress + index * 4) === nid) return entry.callAddress + index * 8;
            }
        }
    }

    private updateModuleFunctions(moduleImport: ElfPspModuleImport) {
        const library = this.moduleManager.findByName(moduleImport.name);
        const libraryName = library?.moduleName ?? moduleImport.name;
        const nidsStream = this.memory.sliceWithSize(moduleImport.nidAddress, moduleImport.functionCount * 4);
        const callStream = this.memory.sliceWithSize(moduleImport.callAddress, moduleImport.functionCount * 8);
        const registeredNativeFunctions: NativeFunction[] = [];
        const unresolved: string[] = [];
        for (let index = 0; index < moduleImport.functionCount; index++) {
            const nid = nidsStream.readUInt32();
            let native = library?.getByNid(nid);
            if (!native) {
                const symbol = ModuleKnownFunctionNamesDatabase?.[libraryName]?.[sprintf('0x%08X', nid)];
                native = createUnlinkedImport(libraryName, nid, symbol);
            }
            if (native.unimplemented) unresolved.push(native.name);
            registeredNativeFunctions.push(native);
            const syscall = this.syscallManager.register(native);
            this.importSyscalls.push(syscall);
            const instruction = PspElfLoader.assembler.assemble(0, sprintf('syscall %d', syscall))[0].IDATA >>> 0;
            if (native.unimplemented || native.preferGuestExport) {
                this.guestFunctionImports.push({library: moduleImport.name, nid,
                    address: moduleImport.callAddress + index * 8, fallback: instruction, target: 0});
            }
            callStream.writeUInt32(RETURN_TO_CALLER).writeUInt32(instruction);
        }
        if (unresolved.length && this.reportUnresolvedImports !== false) console.warn('Unresolved PSP imports:', unresolved);
        return {name: moduleImport.name, registeredNativeFunctions};
    }

    private updateModuleVars(entry: ElfPspModuleImport, table: number) {
        if ((table & 3) || !this.containsRange(table, entry.variableCount * 8)) throw new Error('Invalid PSP variable table');
        for (let i = 0; i < entry.variableCount; i++) {
            let cursor = this.memory.readUInt32(table + i * 8);
            const nid = this.memory.readUInt32(table + i * 8 + 4);
            const references: VariableReference[] = [];
            const pendingHigh: VariableReference[] = [];
            // Each VStub holds a zero-terminated list of packed type / word-address pairs.
            for (;; cursor += 4) {
                if ((cursor & 3) || !this.containsRange(cursor, 4)) throw new Error('Invalid PSP variable relocation list');
                const word = this.memory.readUInt32(cursor);
                if (!word) break;
                const type = word >>> 26;
                const address = (word & 0x03ffffff) << 2;
                if (!this.containsRange(address, 4)) throw new Error('Invalid PSP variable relocation address');
                const original = this.memory.readUInt32(address);
                const ref = {address, type, original, signedLow: 0};
                if (type === ElfRelocType.MipsHi16) {
                    pendingHigh.push(ref);
                    continue;
                }
                if (type === ElfRelocType.MipsLo16) {
                    for (const high of pendingHigh) {
                        high.signedLow = (original << 16) >> 16;
                        references.push(high);
                    }
                    pendingHigh.length = 0;
                } else if (type !== ElfRelocType.Mips32) continue;
                references.push(ref);
            }
            if (references.length) this.guestVariableImports.push({library: entry.name, nid, references, target: 0});
        }
    }
}

const RETURN_TO_CALLER = 0x03e00008; // jr $ra

function encodeGuestJump(target: number) {
    return 0x08000000 | ((target >>> 2) & 0x03ffffff);
}

registerStateTypes('hle.loader', {PspElfLoader, ElfPspModuleInfo, ElfPspModuleImport, ElfPspModuleExport});
registerStateTypes('elf', {ElfLoader, ElfHeader, ElfProgramHeader, ElfSectionHeader, ElfDwarfLoader, ElfSymbol, MipsAssembler, NativeFunction});
