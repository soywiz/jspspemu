import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, PTR, STRING} from "../utils";
import {SceKernelErrors} from "../SceKernelErrors";
import {internalFonts} from "../font_registry";
import {sceUtility} from "./sceUtility";

const registryNotFound = 0x80082715;
const invalidPath = 0x80082716;
const categoryNotFound = 0x80082718;
const keyAlreadyExists = 0x80082728;
const permissionFailure = 0x8008273B;
const keyNameSize = 27;
const readWrite = 1;
const messengerCategory = ['CONFIG', 'NETWORK', 'GO_MESSENGER'];
const infrastructureCategory = ['CONFIG', 'NETWORK', 'INFRASTRUCTURE'];

type RegistryValue = RegistryCategory | number | string | Uint8Array;
interface RegistryCategory {
    [name: string]: RegistryValue;
}

interface RegistryHandle {
    name: string;
    root: RegistryCategory;
    writable: boolean;
}

interface CategoryHandle {
    registry: RegistryHandle;
    directory: RegistryCategory;
    path: string[];
    writable: boolean;
    keys: (string | undefined)[];
}

const fontPath = 'flash0:/font';
// Registry sizes and resolutions are stored as 26.6 fixed-point values.
const fontProperties: RegistryCategory = Object.fromEntries(internalFonts.map((font, index) => [`INFO${index}`, {
    h_size: font.size * 64,
    v_size: font.size * 64,
    h_resolution: 128 * 64,
    v_resolution: 128 * 64,
    extra_attributes: 0,
    weight: 0,
    family_code: font.family,
    style: font.style,
    sub_style: 0,
    language_code: font.language,
    region_code: 0,
    country_code: font.country,
    file_name: font.file,
    font_name: font.name,
    expire_date: 0,
    shadow_option: 0,
}]));

const systemRegistry: RegistryCategory = {
    REGISTRY: {},
    CONFIG: {
        NETWORK: {GO_MESSENGER: {auth_name: ""}, INFRASTRUCTURE: {}},
        PREMO: {
            guide_page: 1,
            response: 0,
            ps3_name: "",
            ps3_mac: new Uint8Array(6),
            ps3_keytype: 0,
            ps3_key: new Uint8Array(16),
        },
    },
    DATA: {
        FONT: {
            path_name: fontPath,
            num_fonts: internalFonts.length,
            PROPERTY: fontProperties,
        },
    },
    SYSPROFILE: {
        sound_reduction: 0,
        RESOLUTION: {horizontal: 0x2012, vertical: 0x2012},
    },
};

export class sceReg {
    private static readonly storageLoads = new WeakMap<sceReg, Promise<void>>();
    private static readonly storageLoadFailed = new WeakSet<sceReg>();
    private openCount = 0;
    private nextRegistryHandle = 1;
    private nextCategoryHandle = 1;
    private system?: RegistryHandle;
    private checkedFontRegistry?: boolean;
    private profiles?: Map<string, RegistryCategory>;
    private registries?: Map<number, RegistryHandle>;
    private removingProfiles?: Set<string>;
    private readonly categories = new Map<number, CategoryHandle | RegistryCategory>();

    constructor(private context: EmulatorContext) { }

    loadPersisted() {
        if (this.profiles || this.system) return;
        const pending = sceReg.storageLoads.get(this);
        if (pending) return pending;
        const storage = this.context.registryStorage;
        if (!storage) return;
        const load = storage.then(async database => {
            const names = await database.keysAsync();
            const entries = await Promise.all(names.map(async name => [name, await database.getAsync(name) as unknown] as const));
            sceReg.storageLoadFailed.delete(this);
            const profiles = new Map<string, RegistryCategory>();
            for (const [name, root] of entries) if (sceReg.isCategory(root)) profiles.set(name, structuredClone(root));
            const system = profiles.get('system');
            if (system) {
                this.system = {name: 'system', root: system, writable: false};
                this.checkedFontRegistry = false;
            }
            profiles.delete('system');
            this.profiles = profiles;
        }).catch(() => {
            // Registry reads can use the firmware defaults if storage is unavailable.
            sceReg.storageLoadFailed.add(this);
        }).finally(() => sceReg.storageLoads.delete(this));
        sceReg.storageLoads.set(this, load);
        return load;
    }

    private get systemProfile() {
        const system = this.system ??= {name: "system", root: structuredClone(systemRegistry), writable: false};
        if (!this.checkedFontRegistry) {
            // Older system registries stored the standard path and count with an empty PROPERTY directory.
            const font = sceReg.findCategory(system.root, ['DATA', 'FONT']);
            const properties = font?.PROPERTY;
            if (font?.path_name === fontPath && font.num_fonts === internalFonts.length &&
                sceReg.isCategory(properties) && !Object.keys(properties).length) {
                Object.assign(properties, structuredClone(fontProperties));
            }
            this.checkedFontRegistry = true;
        }
        return system;
    }

    withPersistedRegistry<T>(action: () => T | Promise<T>): T | Promise<T> {
        const loading = this.loadPersisted();
        return loading ? loading.then(action) : action();
    }

    getNetworkLatestId() {
        const directory = this.system && sceReg.findCategory(this.system.root, infrastructureCategory);
        const id = directory?.latest_id;
        if (typeof id === 'number') return id;
        const utility = this.context.moduleManager?.findByName('sceUtility')?.getInstance(sceUtility);
        return utility?.legacyNetworkLatestId ?? 1;
    }

    setNetworkLatestId(id: number) {
        return this.withPersistedRegistry(() => this.saveNetworkLatestId(id));
    }

    private saveNetworkLatestId(id: number) {
        if (sceReg.storageLoadFailed.has(this)) return SceKernelErrors.ERROR_ERRNO_IO_ERROR;
        const root = this.systemProfile.root;
        const directory = sceReg.findCategory(root, infrastructureCategory, true);
        if (!directory) return categoryNotFound;
        const storage = this.context.registryStorage;
        const updateLive = () => {
            const current = sceReg.findCategory(root, infrastructureCategory, true);
            if (!current) return categoryNotFound;
            sceReg.put(current, 'latest_id', id);
            return 0;
        };
        if (!storage) return updateLive();
        return storage.then(database => database.updateAsync<RegistryCategory>('system', current => {
            const saved = sceReg.isCategory(current) ? current : structuredClone(systemRegistry);
            const network = sceReg.findCategory(saved, infrastructureCategory, true);
            if (!network) throw new Error('Invalid infrastructure registry category');
            sceReg.put(network, 'latest_id', id);
            return saved;
        })).then(updateLive, () => SceKernelErrors.ERROR_ERRNO_IO_ERROR);
    }

    getMessengerAuthName() {
        const name = sceReg.findCategory(this.systemProfile.root, messengerCategory)?.auth_name;
        return typeof name === 'string' ? name : '';
    }

    setMessengerAuthName(name: string) {
        const directory = sceReg.findCategory(this.systemProfile.root, messengerCategory, true);
        if (!directory) return false;
        sceReg.put(directory, 'auth_name', name);
        return true;
    }

    private get profileRoots() { return this.profiles ??= new Map<string, RegistryCategory>(); }
    private get openProfiles() { return this.registries ??= new Map<number, RegistryHandle>(); }
    private registry(handle: number) { return handle === 0 ? this.systemProfile : this.openProfiles.get(handle); }

    private category(handle: number): CategoryHandle | undefined {
        const value = this.categories.get(handle);
        if (!value) return undefined;
        if (Array.isArray(value.keys)) return value as CategoryHandle;
        // Saved categories from the read-only registry held their value objects directly.
        const directory = value as RegistryCategory;
        const category = {registry: this.systemProfile, directory, path: [], writable: false, keys: Object.keys(directory)};
        this.categories.set(handle, category);
        return category;
    }

    private registryName(params: Stream | null) {
        if (!params || params.available < 272) return undefined;
        const parameter = params.clone();
        const kind = parameter.readUInt32();
        parameter.position = 260;
        const length = parameter.readUInt32();
        if (length > 256) return undefined;
        parameter.position = 4;
        const name = parameter.readStringz(length).replace(/\/+$/, "");
        return kind === 1 || /(?:^|\/)system$/i.test(name) ? "system" : name || undefined;
    }

    @nativeFunction(0x92E41280, 150)
    @nativeFunction(0xDBA46704, 660)
    @I32 sceRegOpenRegistry(@PTR params: Stream | null, @I32 mode: number, @PTR handle: Stream | null) {
        return this.withPersistedRegistry(() => this.openRegistry(params, mode, handle));
    }

    private openRegistry(params: Stream | null, mode: number, handle: Stream | null) {
        const name = this.registryName(params) ?? "system";
        const writable = mode === readWrite;
        if (name === "system") {
            this.writeWord(handle, 0);
            this.openCount++;
            this.systemProfile.writable = writable;
            return 0;
        }
        if (!handle || handle.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
        if (!writable && mode !== 2) return SceKernelErrors.ERROR_INVALID_MODE;
        if (this.removingProfiles?.has(name)) return SceKernelErrors.ERROR_BUSY;
        let root = this.profileRoots.get(name);
        if (!root) {
            if (!writable) return registryNotFound;
            this.profileRoots.set(name, root = {});
        }
        this.nextRegistryHandle ??= 1;
        const id = this.nextRegistryHandle++;
        this.openProfiles.set(id, {name, root, writable});
        handle.writeUInt32(id);
        return 0;
    }

    @nativeFunction(0xFA8A5739, 150)
    @nativeFunction(0x49D77D65, 660)
    @I32 sceRegCloseRegistry(@I32 handle: number) {
        const registry = this.registry(handle);
        if (!registry) return registryNotFound;
        if (handle === 0) {
            if (this.openCount > 0) this.openCount--;
            if (this.openCount > 0) return 0;
            registry.writable = false;
        } else {
            this.openProfiles.delete(handle);
        }
        for (const id of this.categories.keys()) {
            if (this.category(id)?.registry === registry) this.categories.delete(id);
        }
        return 0;
    }

    @nativeFunction(0x39461B4D, 150)
    @nativeFunction(0x5FD4764A, 660)
    @I32 sceRegFlushRegistry(@I32 handle: number) {
        if (handle === 0 && !this.openCount) return registryNotFound;
        const registry = this.registry(handle);
        if (!registry) return registryNotFound;
        if (sceReg.storageLoadFailed.has(this)) return SceKernelErrors.ERROR_ERRNO_IO_ERROR;
        const storage = this.context.registryStorage;
        if (!storage) return SceKernelErrors.ERROR_ERRNO_IO_ERROR;
        const root = structuredClone(registry.root);
        return storage.then(database => database.replaceAsync([[registry.name, root]], []))
            .then(() => 0, () => SceKernelErrors.ERROR_ERRNO_IO_ERROR);
    }

    @nativeFunction(0xDEDA92BF, 150)
    @I32 sceRegRemoveRegistry(@PTR params: Stream | null) {
        const name = this.registryName(params);
        if (!name) return SceKernelErrors.ERROR_INVALID_ARGUMENT;
        if (name === "system") return permissionFailure;
        for (const registry of this.openProfiles.values()) if (registry.name === name) return SceKernelErrors.ERROR_BUSY;
        if (this.removingProfiles?.has(name)) return SceKernelErrors.ERROR_BUSY;
        if (!this.profileRoots.has(name)) return registryNotFound;
        if (sceReg.storageLoadFailed.has(this)) return SceKernelErrors.ERROR_ERRNO_IO_ERROR;
        const storage = this.context.registryStorage;
        if (!storage) {
            this.profileRoots.delete(name);
            return 0;
        }
        const pending = this.removingProfiles ??= new Set();
        pending.add(name);
        return storage.then(database => database.replaceAsync([], [name])).then(() => {
            this.profileRoots.delete(name);
            return 0;
        }, () => SceKernelErrors.ERROR_ERRNO_IO_ERROR).finally(() => pending.delete(name));
    }

    private static path(name: string | null) {
        return name?.split('/').filter(Boolean) ?? [];
    }

    private static has(directory: RegistryCategory, name: string) {
        return Object.prototype.hasOwnProperty.call(directory, name);
    }

    private static isCategory(value: unknown): value is RegistryCategory {
        return !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
    }

    private static put(directory: RegistryCategory, name: string, value: RegistryValue) {
        Object.defineProperty(directory, name, {value, writable: true, enumerable: true, configurable: true});
    }

    private static findCategory(root: RegistryCategory, path: string[], create = false) {
        let directory = root;
        for (const name of path) {
            if (!sceReg.has(directory, name)) {
                if (!create) return undefined;
                sceReg.put(directory, name, {});
            }
            const value = directory[name];
            if (!sceReg.isCategory(value)) return undefined;
            directory = value;
        }
        return directory;
    }

    @nativeFunction(0x1D8A762E, 150)
    @nativeFunction(0x4F471457, 660)
    @I32 sceRegOpenCategory(@I32 handle: number, @STRING path: string, @I32 mode: number, @PTR output: Stream | null) {
        if (!output || output.available < 4) return -1;
        output.clone().writeInt32(-1);
        const registry = this.registry(handle);
        if (!registry) return registryNotFound;
        const names = sceReg.path(path);
        if (!names.length) return invalidPath;
        const writable = registry.writable && mode === readWrite;
        const infrastructure = registry === this.system && names.length === infrastructureCategory.length &&
            names.every((name, index) => name === infrastructureCategory[index]);
        const directory = sceReg.findCategory(registry.root, names, writable || infrastructure);
        if (!directory) return categoryNotFound;
        if (infrastructure && !sceReg.has(directory, 'latest_id')) sceReg.put(directory, 'latest_id', this.getNetworkLatestId());
        const categoryHandle = this.nextCategoryHandle++;
        this.categories.set(categoryHandle, {registry, directory, path: names, writable, keys: Object.keys(directory)});
        output.writeInt32(categoryHandle);
        return 0;
    }

    @nativeFunction(0x0CAE832B, 150)
    @nativeFunction(0xFC742751, 660)
    @I32 sceRegCloseCategory(@I32 category: number) {
        this.categories.delete(category);
        return 0;
    }

    @nativeFunction(0x0D69BF40, 150)
    @I32 sceRegFlushCategory(@I32 handle: number) {
        const category = this.category(handle);
        if (!category) return -1;
        const {registry, path} = category;
        // Legacy snapshots carried read-only category views without their registry path.
        if (!path.length) return 0;
        if (registry === this.system && !this.openCount) return -1;
        if (sceReg.storageLoadFailed.has(this)) return SceKernelErrors.ERROR_ERRNO_IO_ERROR;
        const storage = this.context.registryStorage;
        if (!storage) return SceKernelErrors.ERROR_ERRNO_IO_ERROR;
        const directory = structuredClone(category.directory);
        return storage.then(database => database.updateAsync<RegistryCategory>(registry.name, current => {
            const root = sceReg.isCategory(current) ? current : structuredClone(registry.name === 'system' ? systemRegistry : {});
            let parent = root;
            for (const name of path.slice(0, -1)) {
                if (!sceReg.has(parent, name) || !sceReg.isCategory(parent[name])) sceReg.put(parent, name, {});
                parent = parent[name] as RegistryCategory;
            }
            sceReg.put(parent, path[path.length - 1], directory);
            return root;
        })).then(() => 0, () => SceKernelErrors.ERROR_ERRNO_IO_ERROR);
    }

    @nativeFunction(0x4CA16893, 150)
    @I32 sceRegRemoveCategory(@I32 handle: number, @STRING name: string | null) {
        const registry = this.registry(handle);
        if (!registry) return SceKernelErrors.ERROR_INVALID_ID;
        if (!registry.writable) return permissionFailure;
        const path = sceReg.path(name);
        if (!path.length) return invalidPath;
        const parent = sceReg.findCategory(registry.root, path.slice(0, -1));
        const key = path[path.length - 1];
        if (!parent || !sceReg.findCategory(parent, [key])) return categoryNotFound;
        delete parent[key];
        for (const id of this.categories.keys()) {
            const category = this.category(id)!;
            if (category.registry.root === registry.root && path.every((part, index) => category.path[index] === part)) {
                this.categories.delete(id);
            }
        }
        return 0;
    }

    @nativeFunction(0x57641A81, 150)
    @nativeFunction(0x3B6CA1E6, 660)
    @I32 sceRegCreateKey(@I32 handle: number, @STRING name: string | null, @I32 type: number, @I32 size: number) {
        const category = this.category(handle);
        if (!category) return SceKernelErrors.ERROR_INVALID_ID;
        if (!category.writable || !category.registry.writable) return permissionFailure;
        if (!name || name.includes('/') || name.length >= keyNameSize) return SceKernelErrors.ERROR_INVALID_ARGUMENT;
        if (sceReg.has(category.directory, name)) return keyAlreadyExists;
        if (type < 1 || type > 4) return SceKernelErrors.ERROR_INVALID_MODE;
        if (size < 0 || size > this.context.memory.mainRamSize) return SceKernelErrors.ERROR_INVALID_SIZE;
        const value = type === 1 ? {} : type === 2 ? 0 : type === 3 ? "" : new Uint8Array(size);
        sceReg.put(category.directory, name, value);
        return 0;
    }

    @nativeFunction(0x17768E14, 150)
    @nativeFunction(0x49C70163, 660)
    @I32 sceRegSetKeyValue(@I32 handle: number, @STRING name: string | null, @PTR input: Stream | null, @I32 size: number) {
        const category = this.category(handle);
        if (!category) return SceKernelErrors.ERROR_INVALID_ID;
        if (!category.writable || !category.registry.writable) return permissionFailure;
        if (!name || !sceReg.has(category.directory, name)) return -1;
        const current = category.directory[name];
        if (!input || input === Stream.INVALID || size < 0 || input.available < size ||
            (typeof current === 'number' && size < 4)) return SceKernelErrors.ERROR_INVALID_SIZE;
        if (typeof current === 'number') category.directory[name] = input.readInt32();
        else if (typeof current === 'string') category.directory[name] = input.readStringz(size);
        else if (current instanceof Uint8Array) category.directory[name] = input.readBytes(size).slice();
        else return -1;
        return 0;
    }

    @nativeFunction(0x3615BC87, 150)
    @I32 sceRegRemoveKey(@I32 handle: number, @I32 key: number) {
        const category = this.category(handle);
        if (!category) return SceKernelErrors.ERROR_INVALID_ID;
        if (!category.writable || !category.registry.writable) return permissionFailure;
        const name = category.keys[key];
        if (!name || !sceReg.has(category.directory, name)) return SceKernelErrors.ERROR_INVALID_ID;
        const value = category.directory[name];
        if (typeof value === 'object' && !(value instanceof Uint8Array)) return SceKernelErrors.ERROR_INVALID_ID;
        delete category.directory[name];
        for (const id of this.categories.keys()) {
            const other = this.category(id)!;
            if (other.directory !== category.directory) continue;
            const index = other.keys.indexOf(name);
            if (index >= 0) other.keys[index] = undefined;
        }
        return 0;
    }

    @nativeFunction(0x2C0DB9DD, 150)
    @I32 sceRegGetKeysNum(@I32 category: number, @PTR output: Stream | null) {
        const keys = this.category(category)?.directory;
        return keys ? this.writeWord(output, Object.keys(keys).length) : 0;
    }

    @nativeFunction(0x2D211135, 150)
    @I32 sceRegGetKeys(@I32 category: number, @PTR output: Stream | null, @I32 count: number) {
        const keys = this.category(category)?.directory;
        return keys ? this.writeNames(Object.keys(keys), output, count) : 0;
    }

    @nativeFunction(0xBE8C1263, 150)
    @I32 sceRegGetCategoryNumAtRoot(@I32 handle: number, @PTR output: Stream | null) {
        const root = this.registry(handle)?.root;
        return root ? this.writeWord(output, Object.keys(root).length) : 0;
    }

    @nativeFunction(0x835ECE6F, 150)
    @I32 sceRegGetCategoryListAtRoot(@I32 handle: number, @PTR output: Stream | null, @I32 count: number) {
        const root = this.registry(handle)?.root;
        return root ? this.writeNames(Object.keys(root), output, count) : 0;
    }

    @nativeFunction(0xD4475AA8, 150)
    @nativeFunction(0x9980519F, 150)
    @I32 sceRegGetKeyInfo(@I32 category: number, @STRING name: string, @PTR handle: Stream | null,
        @PTR type: Stream | null, @PTR size: Stream | null) {
        const entry = this.category(category);
        if (!entry) return 0;
        if (!sceReg.has(entry.directory, name)) return -1;
        let index = entry.keys.indexOf(name);
        if (index < 0) index = entry.keys.push(name) - 1;
        this.writeWord(handle, index);
        return this.sceRegGetKeyInfoByName(category, name, type, size);
    }

    @nativeFunction(0xC5768D02, 150)
    @nativeFunction(0xF2619407, 660)
    @I32 sceRegGetKeyInfoByName(@I32 category: number, @STRING name: string, @PTR type: Stream | null, @PTR size: Stream | null) {
        const keys = this.category(category)?.directory;
        if (!keys) return 0;
        if (!Object.prototype.hasOwnProperty.call(keys, name)) return -1;
        const value = keys[name];
        if (typeof value === "number") {
            this.writeWord(type, 2);
            this.writeWord(size, 4);
        } else if (typeof value === "string") {
            this.writeWord(type, 3);
            this.writeWord(size, value.length + 1);
        } else if (value instanceof Uint8Array) {
            this.writeWord(type, 4);
            this.writeWord(size, value.length);
        } else {
            this.writeWord(type, 1);
            this.writeWord(size, 0);
        }
        return 0;
    }

    @nativeFunction(0x28A8E98A, 150)
    @nativeFunction(0xF4A3E396, 660)
    @I32 sceRegGetKeyValue(@I32 category: number, @I32 handle: number, @PTR output: Stream | null, @I32 size: number) {
        const entry = this.category(category);
        if (!entry) return 0;
        const name = entry.keys[handle];
        if (name === undefined || !sceReg.has(entry.directory, name)) return categoryNotFound;
        return this.writeValue(output, size, entry.directory[name]);
    }

    @nativeFunction(0x30BE0259, 150)
    @nativeFunction(0x38415B9F, 660)
    @I32 sceRegGetKeyValueByName(@I32 category: number, @STRING name: string, @PTR output: Stream | null, @I32 size: number) {
        const keys = this.category(category)?.directory;
        if (!keys) return 0;
        if (!Object.prototype.hasOwnProperty.call(keys, name)) return -1;
        return this.writeValue(output, size, keys[name]);
    }

    private writeNames(names: string[], output: Stream | null, requested: number) {
        const count = Math.min(names.length, requested);
        if (!output || requested < 0 || output.available < count * keyNameSize) return -1;
        for (let index = 0; index < count; index++) {
            output.writeString(names[index].padEnd(keyNameSize, "\0"));
        }
        return 0;
    }

    private writeValue(output: Stream | null, size: number, value: RegistryValue) {
        if (!output || size < 0 || output.available < size) return -1;
        if (typeof value === "number") {
            if (size >= 4) output.writeInt32(value);
        } else if (typeof value === "string") {
            output.writeString((value + "\0").slice(0, size));
        } else if (value instanceof Uint8Array) {
            output.writeBytes(value.subarray(0, size));
        }
        return 0;
    }

    private writeWord(output: Stream | null, value: number) {
        if (!output || output.available < 4) return -1;
        output.writeInt32(value);
        return 0;
    }
}

export class sceReg_driver {
    constructor(private context: EmulatorContext) { }

    private get registry() { return this.context.moduleManager.getByName('sceReg').getInstance(sceReg)!; }

    @nativeFunction(0xD743A608, 660)
    @I32 sceRegFlushCategory(@I32 handle: number) { return this.registry.sceRegFlushCategory(handle); }

    @nativeFunction(0x5FD4764A, 660)
    @I32 sceRegFlushRegistry(@I32 handle: number) { return this.registry.sceRegFlushRegistry(handle); }
}
