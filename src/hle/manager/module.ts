import {NumberDictionary, StringDictionary} from "../../global/utils";
import {NativeFunction} from "../../core/cpu/cpu_core";
import type {PspElfLoader} from "../elf_psp";

export class ModuleWrapper {
    private names: StringDictionary<NativeFunction> = {};
	private nids: NumberDictionary<NativeFunction> = {};

	constructor(public moduleName: string, private _modules: any[]) {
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
}

export class ModuleManager {
	private names: StringDictionary<any[]> = {};
    private moduleWrappers: StringDictionary<ModuleWrapper> = {};
    private aliases: StringDictionary<string> = {};
    private readonly guestModules = new Map<number, PspElfLoader>();
    private nextGuestModuleId = 0x100000;

	constructor(public context:any) {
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
        name = this.aliases[name] ?? name;
        const _classes = this.names[name];
        if (!Array.isArray(_classes)) return undefined;
        return this.moduleWrappers[name] ??= new ModuleWrapper(name, _classes.map(moduleClass => new moduleClass(this.context)));
    }

    registerAlias(name: string, moduleName: string) { this.aliases[name] = moduleName; }

    registerGuestModule(module: PspElfLoader) {
        const id = this.nextGuestModuleId++;
        this.guestModules.set(id, module);
        return id;
    }

    getGuestModuleIds() { return Array.from(this.guestModules.keys()); }
    getGuestModule(id: number) { return this.guestModules.get(id); }
    unregisterGuestModule(id: number) { this.guestModules.delete(id); }

    findGuestModuleId(address: number) {
        const physical = address & 0x1fffffff;
        for (const [id, module] of this.guestModules) {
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
