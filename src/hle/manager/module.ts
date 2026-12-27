import {NumberDictionary, Signal2, StringDictionary} from "../../global/utils";
import {NativeFunction} from "../../core/cpu/cpu_core";
import type {PspElfLoader} from "../elf_psp";
import {KernelObjectCollection, KernelObjectType} from "./kernelobjects";
import type {EmulatorContext} from "../../emu/context";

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
		return this.names[name];
    }

	getByNid(nid: number): NativeFunction {
        const result = this.nids[nid];
        //if (!result) throw (new Error(sprintf("Can't find function '%s':0x%08X", this.moduleName, nid)));
        return result;
    }

    getInstance<T>(moduleClass: abstract new (...args: any[]) => T): T | undefined {
        return this._modules.find(module => module instanceof moduleClass);
    }

    restrict(name: string, nids: readonly number[]) {
        const exports = nids.map(nid => this.getByNid(nid)).filter(Boolean);
        return new ModuleWrapper(name, this._modules, exports);
    }

    includeExports(source: ModuleWrapper, nids: readonly number[]) {
        for (const nid of nids) {
            if (this.nids[nid]) continue;
            const fn = source.getByNid(nid);
            if (!fn) throw new Error(`Missing export ${source.moduleName}/0x${nid.toString(16)}`);
            this.nids[nid] = fn;
            this.names[fn.name] ??= fn;
        }
    }
}

const moduleInitializations = new WeakMap<ModuleManager, Signal2<string, ModuleWrapper>>();

export class ModuleManager {
	private names: StringDictionary<any[]> = {};
    private moduleWrappers: StringDictionary<ModuleWrapper> = {};
    private aliases: StringDictionary<string> = {};
    private readonly aliasNids: StringDictionary<readonly number[]> = {};
    private readonly aliasWrappers: StringDictionary<ModuleWrapper> = {};
    private readonly reexports = new Map<string, {source: string, nids: readonly number[]}[]>();
    private readonly guestModules = new KernelObjectCollection<PspElfLoader>(this.context.kernelObjects, KernelObjectType.Module);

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
        const module = this.findRegistered(this.aliases[name] ?? name);
        const nids = this.aliasNids[name];
        if (!module || !nids) return module;
        return this.aliasWrappers[name] ??= module.restrict(name, nids);
    }

    private findRegistered(name: string): ModuleWrapper | undefined {
        const _classes = this.names[name];
        if (!Array.isArray(_classes)) return undefined;
        const existing = this.moduleWrappers[name];
        if (existing) return existing;
        const module = this.moduleWrappers[name] = new ModuleWrapper(name, _classes.map(moduleClass => new moduleClass(this.context)));
        for (const {source, nids} of this.reexports.get(name) ?? []) {
            module.includeExports(this.getByName(source), nids);
        }
        moduleInitializations.get(this)?.dispatch(name, module);
        return module;
    }

    get initializedModules() { return Object.keys(this.moduleWrappers); }

    registerAlias(name: string, moduleName: string, nids?: readonly number[]) {
        this.aliases[name] = moduleName;
        delete this.aliasWrappers[name];
        if (nids) this.aliasNids[name] = nids.slice();
        else delete this.aliasNids[name];
    }

    registerReexports(name: string, source: string, nids: readonly number[]) {
        const entries = this.reexports.get(name) ?? [];
        entries.push({source, nids: nids.slice()});
        this.reexports.set(name, entries);
        this.moduleWrappers[name]?.includeExports(this.getByName(source), nids);
    }

    registerGuestModule(module: PspElfLoader) {
        const id = this.guestModules.allocate(module);
        module.linkGuestImports();
        if (module.hasGuestExports) {
            for (const [otherId, other] of this.guestModules.entries()) {
                if (otherId !== id) other.linkGuestImports();
            }
        }
        return id;
    }

    getGuestModuleIds() { return this.context.kernelObjects.ids(KernelObjectType.Module); }
    getGuestModule(id: number) { return this.guestModules.get(id); }
    unregisterGuestModule(id: number) {
        const module = this.guestModules.get(id);
        this.guestModules.remove(id);
        if (module?.hasGuestExports) {
            for (const [, other] of this.guestModules.entries()) other.linkGuestImports();
        }
    }

    getGuestModuleVersion(name: string) {
        for (const [, module] of this.guestModules.entries()) {
            if (module.moduleInfo.name === name) return module.moduleInfo.moduleVersion;
        }
    }

    findGuestFunction(library: string, nid: number) {
        for (const [, module] of this.guestModules.entries()) {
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

    private add(name: string, _class: any) {
		if (!_class) throw (new Error("Can't find module '" + name + "'"));
		if (!this.names[name]) this.names[name] = [];
        this.names[name].push(_class);
    }
}
