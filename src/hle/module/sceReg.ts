import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, PTR, STRING} from "../utils";

const registryNotFound = 0x80082715;
const invalidPath = 0x80082716;
const categoryNotFound = 0x80082718;
const keyNameSize = 27;

type RegistryValue = RegistryCategory | number | string | Uint8Array;
interface RegistryCategory {
    [name: string]: RegistryValue;
}

const systemRegistry: RegistryCategory = {
    REGISTRY: {},
    CONFIG: {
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
            path_name: "flash0:/font",
            num_fonts: 18,
            PROPERTY: {},
        },
    },
    SYSPROFILE: {
        sound_reduction: 0,
        RESOLUTION: {horizontal: 0x2012, vertical: 0x2012},
    },
};

export class sceReg {
    private openCount = 0;
    private nextCategoryHandle = 1;
    private readonly categories = new Map<number, RegistryCategory>();

    constructor(_context: EmulatorContext) { }

    @nativeFunction(0x92E41280, 150)
    @I32 sceRegOpenRegistry(@PTR params: Stream | null, @I32 mode: number, @PTR handle: Stream | null) {
        this.writeWord(handle, 0);
        this.openCount++;
        return 0;
    }

    @nativeFunction(0xFA8A5739, 150)
    @I32 sceRegCloseRegistry(@I32 handle: number) {
        if (handle !== 0) return registryNotFound;
        if (this.openCount > 0) this.openCount--;
        if (this.openCount === 0) this.categories.clear();
        return 0;
    }

    @nativeFunction(0x39461B4D, 150)
    @I32 sceRegFlushRegistry(@I32 handle: number) {
        return handle === 0 ? 0 : registryNotFound;
    }

    @nativeFunction(0x1D8A762E, 150)
    @I32 sceRegOpenCategory(@I32 handle: number, @STRING path: string, @I32 mode: number, @PTR output: Stream | null) {
        if (!output || output.available < 4) return -1;
        output.clone().writeInt32(-1);
        if (handle !== 0) return registryNotFound;
        const names = path?.split("/").filter(Boolean);
        if (!names?.length) return invalidPath;

        let category = systemRegistry;
        for (const name of names) {
            if (!Object.prototype.hasOwnProperty.call(category, name)) return categoryNotFound;
            const value = category[name];
            if (typeof value !== "object" || value instanceof Uint8Array) return categoryNotFound;
            category = value;
        }
        const categoryHandle = this.nextCategoryHandle++;
        this.categories.set(categoryHandle, category);
        output.writeInt32(categoryHandle);
        return 0;
    }

    @nativeFunction(0x0CAE832B, 150)
    @I32 sceRegCloseCategory(@I32 category: number) {
        this.categories.delete(category);
        return 0;
    }

    @nativeFunction(0x0D69BF40, 150)
    @I32 sceRegFlushCategory(@I32 category: number) {
        return 0;
    }

    @nativeFunction(0x2C0DB9DD, 150)
    @I32 sceRegGetKeysNum(@I32 category: number, @PTR output: Stream | null) {
        const keys = this.categories.get(category);
        return keys ? this.writeWord(output, Object.keys(keys).length) : 0;
    }

    @nativeFunction(0x2D211135, 150)
    @I32 sceRegGetKeys(@I32 category: number, @PTR output: Stream | null, @I32 count: number) {
        const keys = this.categories.get(category);
        return keys ? this.writeNames(Object.keys(keys), output, count) : 0;
    }

    @nativeFunction(0xBE8C1263, 150)
    @I32 sceRegGetCategoryNumAtRoot(@I32 handle: number, @PTR output: Stream | null) {
        return handle === 0 ? this.writeWord(output, Object.keys(systemRegistry).length) : 0;
    }

    @nativeFunction(0x835ECE6F, 150)
    @I32 sceRegGetCategoryListAtRoot(@I32 handle: number, @PTR output: Stream | null, @I32 count: number) {
        return handle === 0 ? this.writeNames(Object.keys(systemRegistry), output, count) : 0;
    }

    @nativeFunction(0xD4475AA8, 150)
    @I32 sceRegGetKeyInfo(@I32 category: number, @STRING name: string, @PTR handle: Stream | null,
        @PTR type: Stream | null, @PTR size: Stream | null) {
        const keys = this.categories.get(category);
        if (!keys) return 0;
        if (!Object.prototype.hasOwnProperty.call(keys, name)) return -1;
        this.writeWord(handle, Object.keys(keys).indexOf(name));
        return this.sceRegGetKeyInfoByName(category, name, type, size);
    }

    @nativeFunction(0xC5768D02, 150)
    @I32 sceRegGetKeyInfoByName(@I32 category: number, @STRING name: string, @PTR type: Stream | null, @PTR size: Stream | null) {
        const keys = this.categories.get(category);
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
    @I32 sceRegGetKeyValue(@I32 category: number, @I32 handle: number, @PTR output: Stream | null, @I32 size: number) {
        const keys = this.categories.get(category);
        if (!keys) return 0;
        const name = Object.keys(keys)[handle];
        if (name === undefined) return categoryNotFound;
        return this.writeValue(output, size, keys[name]);
    }

    @nativeFunction(0x30BE0259, 150)
    @I32 sceRegGetKeyValueByName(@I32 category: number, @STRING name: string, @PTR output: Stream | null, @I32 size: number) {
        const keys = this.categories.get(category);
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
