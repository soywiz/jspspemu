import {NumberDictionary, Signal2, StringDictionary} from "../../global/utils";
import {NativeFunction} from "../../core/cpu/cpu_core";
import type {PspElfLoader} from "../elf_psp";
import {KernelObjectCollection, KernelObjectType} from "./kernelobjects";
import type {EmulatorContext} from "../../emu/context";
import {OutOfMemoryError, type MemoryPartition} from "./memory";
import {createUnlinkedImport} from "../unlinked_import";

const loadCoreBucketCount = 128;
const residentLibrarySize = 80;

type Reexport = number | {sourceNid: number; nid: number; firmwareVersion: number};
type UnimplementedExport = readonly [nid: number, symbol: string];
const unimplementedExports = new WeakMap<ModuleWrapper, {
    nids: Map<number, NativeFunction>;
    names: Map<string, NativeFunction>;
}>();

function residentLibraryBucket(name: string) {
    let hash = name.length;
    for (let i = 0; i < name.length; i++) hash = ((hash << 5) | (hash >>> 27)) ^ name.charCodeAt(i);
    return (hash ^ (hash >>> 8) ^ (hash >>> 16) ^ (hash >>> 24)) & (loadCoreBucketCount - 1);
}

export class ModuleWrapper {
    private names: StringDictionary<NativeFunction> = {};
	private nids: NumberDictionary<NativeFunction> = {};

	constructor(public moduleName: string, private _modules: any[], exports?: readonly NativeFunction[]) {
        if (exports) {
            exports.forEach(fn => this.registerNative(fn));
            return;
        }
		_modules.forEach((_module) => {
			if (typeof _module.natives != 'undefined') {
                const natives: any[] = _module.natives;
                for (let nativeGenerator of natives) {
					//console.error('Registered native', native.name);
					this.registerNative(nativeGenerator(_module));
				}
			}
			for (const key in _module) {
				if (key == 'natives') continue;
                const item: any = _module[key];
                if (item && item instanceof NativeFunction) {
                    const nativeFunction: NativeFunction = item;
                    nativeFunction.name = key;
					this.registerNative(nativeFunction);
				}
			}
		});
    }
	
	private registerNative(nf:NativeFunction) {
		this.nids[nf.nid] = nf;
		this.names[nf.name] = nf;
	}

	getByName(name: string): NativeFunction {
		return this.names[name] ?? unimplementedExports.get(this)?.names.get(name);
    }

	getByNid(nid: number): NativeFunction {
        return this.nids[nid] ?? unimplementedExports.get(this)?.nids.get(nid);
    }

    declareUnimplemented(entries: readonly UnimplementedExport[] | undefined) {
        if (!entries?.length) return;
        const nids = new Map<number, NativeFunction>(), names = new Map<string, NativeFunction>();
        for (const [nid, symbol] of entries) {
            if (this.nids[nid]) continue;
            const fn = createUnlinkedImport(this.moduleName, nid, symbol);
            nids.set(nid, fn);
            if (!names.has(symbol)) names.set(symbol, fn);
        }
        unimplementedExports.set(this, {nids, names});
    }

    getInstance<T>(moduleClass: abstract new (...args: any[]) => T): T | undefined {
        return this._modules.find(module => module instanceof moduleClass);
    }

    restrict(name: string, nids?: readonly number[]) {
        if (nids) return new ModuleWrapper(name, this._modules, nids.map(nid => this.nids[nid]).filter(Boolean));
        const alias = new ModuleWrapper(name, this._modules, []);
        alias.names = this.names;
        alias.nids = this.nids;
        return alias;
    }

    includeExports(source: ModuleWrapper, entries?: readonly Reexport[]) {
        for (const entry of entries ?? Object.keys(source.nids).map(Number)) {
            const nid = typeof entry === 'number' ? entry : entry.nid;
            if (this.nids[nid]) continue;
            const sourceNid = typeof entry === 'number' ? entry : entry.sourceNid;
            const original = source.nids[sourceNid];
            if (!original) throw new Error(`Missing export ${source.moduleName}/0x${sourceNid.toString(16)}`);
            const fn = typeof entry === 'number' ? original :
                Object.assign(new NativeFunction(), original, {nid, firmwareVersion: entry.firmwareVersion});
            this.nids[nid] = fn;
            this.names[fn.name] ??= fn;
        }
        if (!entries) {
            for (const provider of source._modules) {
                if (!this._modules.includes(provider)) this._modules.push(provider);
            }
        }
    }
}

const moduleInitializations = new WeakMap<ModuleManager, Signal2<string, ModuleWrapper>>();
const moduleRegistrations = new WeakMap<ModuleManager, {
    aliasNids: Map<string, readonly number[]>;
    aliasWrappers: Map<string, ModuleWrapper>;
    reexports: Map<string, {source: string, exports?: readonly Reexport[]}[]>;
    unimplemented: Map<string, readonly UnimplementedExport[]>;
}>();

export class ModuleManager {
	private names: StringDictionary<any[]> = {};
    private moduleWrappers: StringDictionary<ModuleWrapper> = {};
    private aliases: StringDictionary<string> = {};
    private readonly guestModules = new KernelObjectCollection<PspElfLoader>(this.context.kernelObjects, KernelObjectType.Module);
    private nextGuestModuleSecondaryId?: number;
    private guestModuleDescriptorsEnabled = false;
    private loadCoreControlAddress = 0;
    private loadCoreLibraryBlocks?: Map<number, {block: MemoryPartition, bucket: number}[]>;

    get onModuleInitialized() {
        let signal = moduleInitializations.get(this);
        if (!signal) {
            signal = new Signal2();
            moduleInitializations.set(this, signal);
        }
        return signal;
    }

	constructor(public context: EmulatorContext) {
	}

    private get registrations() {
        // The current build owns these tables, even when it restores older guest state.
        let registrations = moduleRegistrations.get(this);
        if (!registrations) {
            registrations = {aliasNids: new Map(), aliasWrappers: new Map(), reexports: new Map(), unimplemented: new Map()};
            moduleRegistrations.set(this, registrations);
        }
        return registrations;
    }

	registerClass(clazz: any) {
        this.add(clazz.name, clazz);
    }
	
	registerModule(_module: any) {
		for (const key in _module) {
			if (key == 'createNativeFunction') continue;
			if (key == 'natives') continue;
			const _class = _module[key];
            this.add(key, _class);
		}
	}
	
	/*
	getByClass<T>(clazz: Class<T>):T {
		return null;
	}
	*/

    getByName(name: string): ModuleWrapper {
        const module = this.findByName(name);
        if (!module) throw new Error("Can't find module '" + name + "'");
        return module;
    }

    findByName(name: string): ModuleWrapper | undefined {
        const canonical = this.aliases[name] ?? name;
        const module = this.findRegistered(canonical);
        const {aliasNids, aliasWrappers, unimplemented} = this.registrations;
        const nids = aliasNids.get(name);
        const declarations = unimplemented.get(name);
        if (!module && !declarations) return;
        if (module && !nids && (name === canonical || (!declarations && !unimplemented.has(canonical)))) return module;
        const existing = aliasWrappers.get(name);
        if (existing) return existing;
        const displayName = nids || declarations ? name : canonical;
        const wrapper = module?.restrict(displayName, nids) ?? new ModuleWrapper(displayName, []);
        wrapper.declareUnimplemented(declarations);
        aliasWrappers.set(name, wrapper);
        return wrapper;
    }

    private findRegistered(name: string): ModuleWrapper | undefined {
        const _classes = this.names[name];
        if (!Array.isArray(_classes)) return undefined;
        const existing = this.moduleWrappers[name];
        if (existing) return existing;
        const module = this.moduleWrappers[name] = new ModuleWrapper(name, _classes.map(moduleClass => new moduleClass(this.context)));
        for (const {source, exports} of this.registrations.reexports.get(name) ?? []) {
            module.includeExports(this.getByName(source), exports);
        }
        module.declareUnimplemented(this.registrations.unimplemented.get(name));
        moduleInitializations.get(this)?.dispatch(name, module);
        return module;
    }

    get initializedModules() { return Object.keys(this.moduleWrappers); }

    getInitializedInstance<T>(name: string, moduleClass: abstract new (...args: any[]) => T) {
        return this.moduleWrappers[this.aliases[name] ?? name]?.getInstance(moduleClass);
    }

    registerUnimplemented(catalog: readonly (readonly [string, readonly UnimplementedExport[]])[]) {
        this.registrations.unimplemented = new Map(catalog);
    }

    registerAlias(name: string, moduleName: string, nids?: readonly number[]) {
        this.aliases[name] = moduleName;
        const {aliasNids, aliasWrappers} = this.registrations;
        aliasWrappers.delete(name);
        if (nids) aliasNids.set(name, nids.slice());
        else aliasNids.delete(name);
    }

    registerReexports(name: string, source: string, exports?: readonly Reexport[]) {
        const {reexports} = this.registrations;
        const entries = reexports.get(name) ?? [];
        entries.push({source, exports: exports?.slice()});
        reexports.set(name, entries);
        this.moduleWrappers[name]?.includeExports(this.getByName(source), exports);
    }

    registerGuestModule(module: PspElfLoader) {
        module.secondaryId = this.initializeGuestModuleSecondaryIds();
        this.nextGuestModuleSecondaryId = module.secondaryId + 1;
        const id = this.guestModules.allocate(module);
        module.linkGuestImports();
        if (module.hasGuestExports) {
            for (const [otherId, other] of this.guestModules.entries()) {
                if (otherId !== id) other.linkGuestImports();
            }
        }
        if (this.guestModuleDescriptorsEnabled) this.refreshGuestModuleDescriptors();
        if (this.loadCoreControlAddress) this.refreshLoadCoreLibraries();
        return id;
    }

    getGuestModuleIds() { return this.context.kernelObjects.ids(KernelObjectType.Module); }
    getGuestModule(id: number) { return this.guestModules.get(id); }
    unregisterGuestModule(id: number) {
        const module = this.guestModules.get(id);
        this.guestModules.remove(id);
        module?.releaseKernelDescriptor();
        for (const {block} of this.loadCoreLibraryBlocks?.get(id) ?? []) block.deallocate();
        this.loadCoreLibraryBlocks?.delete(id);
        if (this.guestModuleDescriptorsEnabled) this.refreshGuestModuleDescriptors();
        if (this.loadCoreControlAddress) this.refreshLoadCoreLibraries();
        if (module?.hasGuestExports) {
            for (const [, other] of this.guestModules.entries()) other.linkGuestImports();
        }
    }

    private initializeGuestModuleSecondaryIds() {
        if (this.nextGuestModuleSecondaryId === undefined) {
            let next = 0x10001;
            // Older snapshots only recorded primary UIDs. Rebuild the secondary IDs in registration order.
            for (const [, module] of this.guestModules.entries()) module.secondaryId = next++;
            this.nextGuestModuleSecondaryId = next;
        }
        return this.nextGuestModuleSecondaryId;
    }

    getGuestModuleDescriptor(id: number | undefined) {
        if (id === undefined) return 0;
        this.initializeGuestModuleSecondaryIds();
        let module = this.guestModules.get(id);
        if (!module) {
            for (const [primaryId, candidate] of this.guestModules.entries()) {
                if (candidate.secondaryId !== id) continue;
                module = candidate;
                id = primaryId;
                break;
            }
        }
        if (!module) return 0;
        if (!module.kernelDescriptorAddress) {
            if (!module.ensureKernelDescriptor(id)) return 0;
            this.guestModuleDescriptorsEnabled = true;
            this.refreshGuestModuleDescriptors();
        }
        return module.kernelDescriptorAddress;
    }

    getGuestModuleByDescriptor(address: number) {
        if (!address) return;
        for (const [, module] of this.guestModules.entries()) {
            if (module.kernelDescriptorAddress === address) return module;
        }
    }

    private refreshGuestModuleDescriptors() {
        let next = 0, last = 0, count = 0;
        for (const [id, module] of Array.from(this.guestModules.entries()).reverse()) {
            const address = module.ensureKernelDescriptor(id);
            if (!address) continue;
            this.context.memory.writeInt32(address, next);
            next = address;
            if (!last) last = address;
            count++;
        }
        if (this.loadCoreControlAddress) {
            const {memory} = this.context;
            memory.sw(this.loadCoreControlAddress + 524, next);
            memory.sw(this.loadCoreControlAddress + 528, last);
            memory.sw(this.loadCoreControlAddress + 532, count);
            memory.sw(this.loadCoreControlAddress + 536, (this.nextGuestModuleSecondaryId ?? 0x10001) - 1);
        }
    }

    getLoadCoreControlBlock() {
        if (this.loadCoreControlAddress) return this.loadCoreControlAddress;
        const {memory, memoryManager} = this.context;
        try {
            this.loadCoreControlAddress = memoryManager.kernelPartition.allocateLow(0x400, 'LoadCore control block', 64).low;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return 0;
            throw error;
        }
        memory.memset(this.loadCoreControlAddress, 0, 0x400);
        this.initializeGuestModuleSecondaryIds();
        this.guestModuleDescriptorsEnabled = true;
        this.refreshGuestModuleDescriptors();
        this.refreshLoadCoreLibraries();
        return this.loadCoreControlAddress;
    }

    private refreshLoadCoreLibraries() {
        const {memory} = this.context;
        const blocks = this.loadCoreLibraryBlocks ??= new Map();
        const buckets = new Uint32Array(loadCoreBucketCount);
        for (const [id, module] of this.guestModules.entries()) {
            let libraries = blocks.get(id);
            if (!libraries) {
                libraries = this.createResidentLibraryBlocks(module);
                blocks.set(id, libraries);
            }
            for (const {block, bucket} of libraries) {
                memory.sw(block.low, buckets[bucket]);
                buckets[bucket] = block.low;
            }
        }
        for (let bucket = 0; bucket < buckets.length; bucket++) memory.sw(this.loadCoreControlAddress + bucket * 4, buckets[bucket]);
    }

    private createResidentLibraryBlocks(module: PspElfLoader) {
        const {memory, memoryManager} = this.context;
        const blocks: {block: MemoryPartition, bucket: number}[] = [];
        for (const {address, entry, name} of module.getResidentLibraries()) {
            const copiedName = entry.nameOffset < 0x80000000;
            let block: MemoryPartition;
            try {
                block = memoryManager.kernelPartition.allocateLow(residentLibrarySize + (copiedName ? name.length + 1 : 0), 'LoadCore resident library', 4);
            } catch (error) {
                if (error instanceof OutOfMemoryError) break;
                throw error;
            }
            memory.memset(block.low, 0, block.size);
            const record = memory.getPointerStream(block.low, block.size)!;
            const exports = entry.functionCount + entry.variableCount;
            record.sliceFrom(4).writeUInt32(address).writeUInt16(entry.version).writeUInt16(entry.flags)
                .writeUInt16(entry.functionCount).writeUInt16(entry.variableCount).writeUInt32(exports);
            record.sliceFrom(32).writeUInt32(entry.exports).writeUInt32(entry.exports + exports * 4)
                .writeUInt32(exports * 2).writeUInt32(exports + ((exports + 1) >>> 1));
            record.sliceFrom(60).writeUInt32(Number(module.partition.root !== memoryManager.kernelPartition))
                .writeUInt32(0).writeUInt32(copiedName ? block.low + residentLibrarySize : entry.nameOffset).writeUInt32(Number(copiedName));
            if (copiedName) record.sliceFrom(residentLibrarySize).writeStringz(name);
            blocks.push({block, bucket: residentLibraryBucket(name)});
        }
        return blocks;
    }

    getGuestModuleVersion(name: string) {
        const id = this.findGuestModuleIdByName(name);
        return id === undefined ? undefined : this.getGuestModule(id)?.moduleInfo.moduleVersion;
    }

    findGuestModuleIdByName(name: string, latest = false) {
        let match: number | undefined;
        for (const [id, module] of this.guestModules.entries()) {
            if (module.moduleInfo.name !== name) continue;
            if (!latest) return id;
            match = id;
        }
        return match;
    }

    findGuestFunction(library: string | null, nid: number, moduleName: string | null = null) {
        for (const [, module] of this.guestModules.entries()) {
            if (moduleName !== null && module.moduleInfo.name !== moduleName) continue;
            const target = module.getGuestFunction(library, nid);
            if (target !== undefined) return target;
        }
    }

    findGuestVariable(library: string, nid: number) {
        for (const [, module] of this.guestModules.entries()) {
            const target = module.getGuestVariable(library, nid);
            if (target !== undefined) return target;
        }
    }

    findGuestModuleId(address: number) {
        const physical = address & 0x1fffffff;
        for (const [id, module] of this.guestModules.entries()) {
            const start = module.textAddress;
            const size = module.textSize + module.dataSize + module.bssSize;
            if (start && physical >= start && physical - start < size) return id;
        }
    }

    findGuestModuleIdBySegment(address: number) {
        const physical = address & 0x1fffffff;
        for (const [id, module] of this.guestModules.entries()) {
            for (const segment of module.segments) {
                const offset = physical - (segment.address & 0x1fffffff);
                if (offset >= 0 && offset < segment.size) return id;
            }
        }
    }

    private add(name: string, _class: any) {
		if (!_class) throw (new Error("Can't find module '" + name + "'"));
		if (!this.names[name]) this.names[name] = [];
        this.names[name].push(_class);
    }
}
