import {type CpuBackend, CpuState, InstructionCache, InvalidatableCpuFunction} from "../core/cpu/cpu_core";
import {PspControllerContributor} from "../core/controller";
import {InterruptHandler, InterruptHandlers} from "../core/interrupt";
import {PspGpuCallback} from "../core/gpu/gpu_core";
import {DisplayFrameState, OptimizedBatch} from "../core/gpu/gpu_vertex";
import {Integer64} from "../global/int64";
import {crc32} from "../format/zlib";
import {getStateCallback, getStatePrototype, getStateTypeName, getStateTypePreparation, restoreStateCallback} from "../global/state_callback";
import {BaseAsyncStream, BufferedAsyncStream, GrowableStream, MemoryAsyncStream, Stream, UrlAsyncStream} from "../global/stream";
import {ArrayBufferUtils, PromiseFast, WaitingThreadInfo} from "../global/utils";
import {HleDirectory, HleFile, Uri} from "../hle/manager/file";
import {Callback} from "../hle/manager/callback";
import {ModuleManager, ModuleWrapper} from "../hle/manager/module";
import {PspAudioChannel, Sample} from "../core/audio";
import {KernelWaitQueue} from "../hle/manager/waitqueue";
import {MyStorage} from "../hle/vfs/indexeddb";
import {FileOpenFlags, VfsEntry, VfsEntryStream} from "../hle/vfs/vfs";
import {StorageVfs, StorageVfsEntry} from "../hle/vfs/vfs_storage";
import {MemoryVfsEntry} from "../hle/vfs/vfs_memory";
import {guestMemoryBase, Memory, savedBufferLength} from "../core/memory";
import type {WasmCompileRegion} from "../core/cpu/cpu_wasm_blocks";
import {packWasmResumeProfile, portableWasmResumeGamePrefix, unpackWasmResumeProfile} from "./wasm_resume_profiles";

type Value = string | number | boolean | null | [number] | [string];
type Properties = [string, Value, number][];
type Entries = [Value, Value][];
type Page = [offset: number, size: number];
type Node = (
    {kind: 'object', prototype: string, properties: Properties} |
    {kind: 'array', length: number, properties: Properties} |
    {kind: 'map' | 'weakmap', entries: Entries} |
    {kind: 'set', values: Value[]} |
    {kind: 'date', time: Value} |
    {kind: 'buffer', size: number, pages: Page[]} |
    {kind: 'view', type: string, buffer: Value, offset: number, length: number} |
    {kind: 'wasm', buffer: Value} |
    {kind: 'cardFile', path: string, truncatedContent?: Value} |
    {kind: 'reference'} |
    {kind: 'callback', name: string, parameters: Value}
) & {anchor?: string};

const version = 1;
export const legacyStateBackends: readonly CpuBackend[] = ['javascript', 'wasm', 'interpreter'];
const pageSize = 4096;
const wasmPageSize = 64 * 1024;
const maxFileSize = 256 * 1024 * 1024;
const maxBufferBytes = 512 * 1024 * 1024;
const maxMetadataSize = 16 * 1024 * 1024;
const views = new Map<string, new (buffer: ArrayBufferLike, offset: number, length: number) => ArrayBufferView>([
    Float32Array, Float64Array, Int8Array, Int16Array, Int32Array,
    Uint8Array, Uint8ClampedArray, Uint16Array, Uint32Array, DataView,
].map(type => [type.name, type] as const));
const types = Object.entries({Object, InterruptHandler, InterruptHandlers, OptimizedBatch, Integer64, Stream, GrowableStream,
    WaitingThreadInfo, HleFile, HleDirectory, Uri, KernelWaitQueue, Callback, PspAudioChannel, Sample, PspGpuCallback,
    VfsEntry, VfsEntryStream, MemoryVfsEntry, BufferedAsyncStream, MemoryAsyncStream, UrlAsyncStream});

function external(value: object) {
    return value instanceof InstructionCache || value instanceof BaseAsyncStream || value instanceof MyStorage ||
        value instanceof PspControllerContributor ||
        (typeof CanvasRenderingContext2D !== 'undefined' && value instanceof CanvasRenderingContext2D) ||
        (typeof OffscreenCanvasRenderingContext2D !== 'undefined' && value instanceof OffscreenCanvasRenderingContext2D) ||
        (typeof ImageData !== 'undefined' && value instanceof ImageData);
}

function check(condition: unknown): asserts condition {
    if (!condition) throw new Error('Invalid or incompatible save state.');
}

function launchTypeName(name: string) { return name.replace(/^_+|\d+$/g, ''); }

/** Objects that the current launch owns, including callbacks that close over the emulator. */
export class StateBindings {
    readonly names = new Map<object, string>();
    readonly objects = new Map<string, object>();
    readonly external = new Set<object>();
    readonly types = new Map<string, object>(types.map(([name, type]) => [name, type.prototype]));
    readonly typeNames = new Map<object, string>(types.map(([name, type]) => [type.prototype, name]));

    constructor(root: object, live: Record<string, object | undefined>) {
        for (const [path, value] of Object.entries(live)) {
            if (value) this.visit(value, '<' + path + '>', true);
        }
        this.visit(root, '');
    }

    bindHleModule(name: string, module: ModuleWrapper) {
        this.visit(module, '/"moduleManager"/"moduleWrappers"/' + JSON.stringify(name));
    }

    private visit(value: unknown, path: string, reference = false) {
        if (value === null || (typeof value !== 'object' && typeof value !== 'function') || this.names.has(value)) return;
        this.names.set(value, path);
        this.objects.set(path, value);
        if (reference || typeof value === 'function' || external(value) || value instanceof Promise) {
            this.external.add(value);
            return;
        }
        if (ArrayBuffer.isView(value) || value instanceof WebAssembly.Memory) {
            this.visit(value.buffer, path + '/buffer');
        } else if (value instanceof Map || value instanceof Set) {
            let index = 0;
            for (const entry of value) {
                if (value instanceof Map) {
                    this.visit(entry[0], path + '/key/' + index);
                    this.visit(entry[1], path + '/value/' + index);
                } else {
                    this.visit(entry, path + '/value/' + index);
                }
                index++;
            }
        } else if (!(ArrayBufferUtils.isBuffer(value) || value instanceof WeakMap || value instanceof Date)) {
            const prototype = Object.getPrototypeOf(value);
            const name = prototype?.constructor?.name;
            if (name && !this.types.has(name)) {
                this.types.set(name, prototype);
                this.typeNames.set(prototype, name);
            }
            for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
                this.visit(descriptor.value, path + '/' + JSON.stringify(key));
            }
        }
    }

    typeName(prototype: object) {
        return getStateTypeName(prototype) ?? this.typeNames.get(prototype);
    }

    prototype(name: string) {
        return getStatePrototype(name) ?? this.types.get(name);
    }
}

// Fast memory leaves most of the PSP address space empty. Test whole groups
// of words before handling the tail of a possibly short last page.
function isZeroPage(words: Uint32Array, start: number, end: number) {
    let i = start;
    for (; i + 8 <= end; i += 8) {
        if (words[i] | words[i + 1] | words[i + 2] | words[i + 3] |
            words[i + 4] | words[i + 5] | words[i + 6] | words[i + 7]) return false;
    }
    for (; i < end; i++) if (words[i]) return false;
    return true;
}

export function encodeState(root: object, bindings: StateBindings, game: string, time: number, vblankEnd: boolean,
                            frame?: DisplayFrameState, modules: readonly string[] = [], wasmResume?: readonly WasmCompileRegion[][]) {
    const ids = new Map<object, number>();
    const nodes: Node[] = [];
    const chunks: Uint8Array[] = [];
    let chunkSize = 0;
    const weakMaps: {map: WeakMap<object, unknown>, entries: Entries, seen: Set<object>}[] = [];

    function encode(value: unknown, path: string): Value {
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
        if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) ? value : [Object.is(value, -0) ? '-0' : String(value)];
        if (value === undefined) return ['undefined'];
        if (value instanceof InvalidatableCpuFunction) return null;
        if (typeof value !== 'object' && typeof value !== 'function') throw unsupported(path, typeof value);
        const previous = ids.get(value);
        if (previous !== undefined) return [previous];

        const id = nodes.length;
        ids.set(value, id);
        nodes.push(null!);
        const anchor = bindings.names.get(value);
        let node: Node;
        if (bindings.external.has(value)) {
            node = {kind: 'reference'};
        } else if (value instanceof StorageVfsEntry) {
            if (!value.openPath) throw unsupported(path, 'closed Memory Stick file');
            node = {kind: 'cardFile', path: value.openPath};
            if (value.truncatedContent) node.truncatedContent = encode(value.truncatedContent, path + '/truncatedContent');
        } else if (typeof value === 'function') {
            const callback = getStateCallback(value);
            if (!callback) throw unsupported(path, 'callback');
            node = {kind: 'callback', name: callback.name, parameters: encode(callback.parameters(), path + '/parameters')};
        } else if (ArrayBuffer.isView(value)) {
            node = {kind: 'view', type: value.constructor.name, buffer: encode(value.buffer, path + '/buffer'),
                offset: value.byteOffset, length: value instanceof DataView ? value.byteLength : (value as Uint8Array).length};
        } else if (ArrayBufferUtils.isBuffer(value)) {
            const pages: Page[] = [];
            const bytes = new Uint8Array(value, 0, savedBufferLength(value));
            const stride = bytes.length < 1024 * 1024 ? Math.max(1, bytes.length) : pageSize;
            const words = stride === pageSize && bytes.length % 4 === 0 ? new Uint32Array(value, 0, bytes.length / 4) : undefined;
            for (let offset = 0; offset < bytes.length; offset += stride) {
                const end = Math.min(offset + stride, bytes.length);
                if (words && isZeroPage(words, offset / 4, end / 4)) continue;
                const last = pages[pages.length - 1];
                if (last && last[0] + last[1] === offset) last[1] += end - offset;
                else pages.push([offset, end - offset]);
                chunkSize += end - offset;
                check(chunkSize <= maxFileSize);
            }
            // The guest is paused through the final copy into the output buffer.
            for (const [offset, length] of pages) chunks.push(bytes.subarray(offset, offset + length));
            node = {kind: 'buffer', size: bytes.length, pages};
        } else if (value instanceof WebAssembly.Memory) {
            node = {kind: 'wasm', buffer: encode(value.buffer, path + '/buffer')};
        } else if (value instanceof Date) {
            node = {kind: 'date', time: encode(value.getTime(), path)};
        } else if (value instanceof Map) {
            node = {kind: 'map', entries: Array.from(value, ([key, item]) =>
                [encode(key, path + '/key'), encode(item, path + '/value')])};
        } else if (value instanceof Set) {
            node = {kind: 'set', values: Array.from(value, item => encode(item, path + '/value'))};
        } else if (value instanceof WeakMap) {
            const entries: Entries = [];
            weakMaps.push({map: value, entries, seen: new Set()});
            node = {kind: 'weakmap', entries};
        } else {
            const portableStream = value instanceof BufferedAsyncStream || value instanceof MemoryAsyncStream || value instanceof UrlAsyncStream;
            if ((external(value) && !portableStream) || value instanceof Promise) throw unsupported(path, value.constructor.name);
            const prototype = Object.getPrototypeOf(value);
            const type = prototype === null ? '' : bindings.typeName(prototype);
            if (!Array.isArray(value) && type === undefined) throw unsupported(path, prototype.constructor.name);
            const properties: Properties = [];
            for (const key of Reflect.ownKeys(value)) {
                if (typeof key !== 'string') throw unsupported(path, 'symbol property');
                if (Array.isArray(value) && key === 'length') continue;
                const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
                if (!('value' in descriptor)) throw unsupported(path + '/' + key, 'accessor');
                const item = key === '_promise' && value instanceof PromiseFast && value.settled ? undefined : descriptor.value;
                const flags = Number(descriptor.writable) | (Number(descriptor.enumerable) << 1) | (Number(descriptor.configurable) << 2);
                properties.push([key, encode(item, path + '/' + key), flags]);
            }
            node = Array.isArray(value) ? {kind: 'array', length: value.length, properties} : {kind: 'object', prototype: type!, properties};
        }
        nodes[id] = Object.assign(node, {anchor});
        return [id];
    }

    encode(root, 'emulator');
    const display = encode(frame, 'display frame');
    let visited = 0;
    while (visited !== ids.size) {
        visited = ids.size;
        for (const {map, entries, seen} of weakMaps) {
            for (const [key, id] of ids) {
                if (seen.has(key)) continue;
                seen.add(key);
                if (map.has(key)) entries.push([[id], encode(map.get(key), 'weak map')]);
            }
        }
    }

    const profile = wasmResume?.length ? packWasmResumeProfile(wasmResume) : undefined;
    const encodeHeader = (wasmResumeBytes?: number) => new TextEncoder().encode(JSON.stringify({
        version, game, time, vblankEnd, nodes, display, modules, wasmResumeBytes,
    }));
    let metadata: Uint8Array | undefined;
    if (profile && chunkSize + profile.byteLength + 4 <= maxFileSize) {
        const nodeCount = nodes.length, chunkCount = chunks.length, previousSize = chunkSize;
        // Store the profile in a regular buffer node. Older readers consume
        // its bytes even though they ignore the optional metadata field.
        encode(profile, 'Wasm resume profile');
        const header = encodeHeader(profile.byteLength);
        if (header.length <= maxMetadataSize && header.length + chunkSize + 4 <= maxFileSize) metadata = header;
        else {
            nodes.length = nodeCount;
            chunks.length = chunkCount;
            chunkSize = previousSize;
        }
    }
    metadata ??= encodeHeader();
    check(metadata.length <= maxMetadataSize && metadata.length + chunkSize + 4 <= maxFileSize);
    const result = new Uint8Array(4 + metadata.length + chunkSize);
    new DataView(result.buffer).setUint32(0, metadata.length, true);
    result.set(metadata, 4);
    let offset = 4 + metadata.length;
    for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.length;
    }
    return result.buffer;
}

function unsupported(path: string, type: string) {
    return new Error(`The current state cannot be saved to the Memory Stick (${type} at ${path}).`);
}

function stateHeaderBytes(data: ArrayBuffer) {
    check(data.byteLength >= 4 && data.byteLength <= maxFileSize);
    const length = new DataView(data).getUint32(0, true);
    check(length <= maxMetadataSize && length <= data.byteLength - 4);
    return new Uint8Array(data, 4, length);
}

export function portableWasmResumeKey(data: ArrayBuffer, game: string) {
    // The header includes the capture time and layout. Leave the memory payload
    // alone here and let the compiler validate each hint against restored RAM.
    return `${portableWasmResumeGamePrefix(game)}${data.byteLength}:${crc32(stateHeaderBytes(data))}`;
}

function stateHeader(data: ArrayBuffer, game: string) {
    const header = stateHeaderBytes(data);
    const metadata = JSON.parse(new TextDecoder().decode(header));
    const sameGame = metadata.game === game || legacyStateBackends.some(backend => metadata.game === game + '-' + backend);
    check(metadata.version === version && sameGame &&
        typeof metadata.time === 'number' && Number.isFinite(metadata.time) && typeof metadata.vblankEnd === 'boolean');
    check(Array.isArray(metadata.nodes) && metadata.nodes.length > 0 && metadata.nodes[0]?.anchor === '');
    const modules: unknown = metadata.modules ?? [];
    check(Array.isArray(modules) && modules.every(name => typeof name === 'string'));
    return {nodes: metadata.nodes as Node[], display: metadata.display as Value, start: 4 + header.byteLength, modules: modules as string[],
        time: metadata.time as number, vblankEnd: metadata.vblankEnd as boolean, wasmResumeBytes: metadata.wasmResumeBytes as unknown};
}

export async function prepareStateResources(data: ArrayBuffer, game: string, storage: StorageVfs,
                                            onWasmResume?: (readProfile: () => WasmCompileRegion[][] | undefined) => void) {
    const files = new Map<number, VfsEntry>();
    const {nodes, modules, start, wasmResumeBytes} = stateHeader(data, game);
    if (onWasmResume && typeof wasmResumeBytes === 'number' && Number.isSafeInteger(wasmResumeBytes) &&
        wasmResumeBytes > 0 && wasmResumeBytes <= data.byteLength - start) {
        const last = nodes[nodes.length - 1];
        if (last.kind === 'buffer' && last.anchor === undefined && last.size === wasmResumeBytes &&
            last.pages?.length === 1 && last.pages[0]?.[0] === 0 && last.pages[0][1] === wasmResumeBytes) {
            onWasmResume(() => unpackWasmResumeProfile(data, data.byteLength - wasmResumeBytes, wasmResumeBytes));
        }
    }
    const preparations = new Set<() => Promise<unknown>>();
    for (const node of nodes) {
        if (node.kind !== 'object') continue;
        const prepare = getStateTypePreparation(node.prototype);
        if (prepare) preparations.add(prepare);
    }
    await Promise.all(Array.from(preparations, run => run()));
    try {
        for (const [index, node] of nodes.entries()) {
            if (node.kind !== 'cardFile') continue;
            check(typeof node.path === 'string' && node.path.length > 0);
            const entry = await storage.openPromiseAsync(node.path, FileOpenFlags.Read, 0);
            files.set(index, entry);
            check(entry instanceof StorageVfsEntry);
        }
        return {files, modules};
    } catch (error) {
        for (const file of files.values()) file.close();
        throw error;
    }
}

// A shared stub is reached by name for one export and by NID for the rest.
// Splitting out a handler changes those paths, but the library and NID are stable.
function bindNativeExports(nodes: Node[], bindings: StateBindings) {
    const exports = new Map<number, object>();
    const retiredProviders = new Set<number>();
    const nidTable = '/"nids"', nameTable = '/"names"', aliases = '/"aliases"';
    nodes.forEach((table, index) => {
        if (table?.kind !== 'object' || !table.anchor) return;
        const byNid = table.anchor.endsWith(nidTable);
        const byName = table.anchor.endsWith(nameTable);
        if (!byNid && !byName && !table.anchor.endsWith(aliases)) return;
        const module = bindings.objects.get(table.anchor.slice(0, table.anchor.lastIndexOf('/')));
        // Registrations belong to this build. Restoring an older catalog would
        // remove new libraries and aliases before a guest loads its next PRX.
        if (module instanceof ModuleManager && !byNid) {
            const registry = bindings.objects.get(table.anchor);
            check(registry);
            exports.set(index, registry);
            if (byName) for (const [name, ref] of table.properties) {
                check(Array.isArray(ref) && typeof ref[0] === 'number');
                const path = table.anchor + '/' + JSON.stringify(name);
                const providers = bindings.objects.get(path);
                const saved = nodes[ref[0]];
                check(Array.isArray(providers) && saved?.kind === 'array' && saved.anchor === path);
                exports.set(ref[0], providers);
                for (const [key, provider] of saved.properties) {
                    if (!Array.isArray(provider) || typeof provider[0] !== 'number') continue;
                    const providerPath = path + '/' + JSON.stringify(key);
                    const reference = nodes[provider[0]];
                    if (reference?.kind === 'reference' && reference.anchor === providerPath && !bindings.objects.has(providerPath)) {
                        retiredProviders.add(provider[0]);
                    }
                }
            }
            return;
        }
        if (!(module instanceof ModuleWrapper) || !(byName || byNid)) return;
        const current = bindings.objects.get(table.anchor);
        check(current);
        // Keep newly implemented exports available to modules loaded after restore.
        exports.set(index, current);
        if (!byNid) return;
        for (const [key, ref] of table.properties) {
            check(Array.isArray(ref) && typeof ref[0] === 'number');
            const fn = module.getByNid(Number(key));
            const saved = nodes[ref[0]];
            check(fn && String(fn.nid) === key && saved?.kind === 'object' &&
                saved.properties.some(([k, v]) => k === 'nid' && v === fn.nid));
            exports.set(ref[0], fn);
            for (const [property, value] of saved.properties) {
                if (property !== 'call' && property !== 'nativeCall') continue;
                check(Array.isArray(value) && typeof value[0] === 'number' && nodes[value[0]]?.kind === 'reference');
                exports.set(value[0], fn[property]);
            }
        }
    });
    return {exports, retiredProviders};
}

// Older launches anchored a UidCollection and its two containers here. Convert
// the saved references before binding the new launch's Map, preserving guest IDs.
function migrateGeCallbacks(nodes: Node[]) {
    const anchor = '/"gpu"/"callbacks"';
    const index = nodes.findIndex(node => node.anchor === anchor);
    const saved = nodes[index];
    if (saved?.kind !== 'object' || launchTypeName(saved.prototype) !== 'UidCollection') return;
    const container = (key: string) => {
        const ref = saved.properties.find(([name]) => name === key)?.[1];
        check(Array.isArray(ref) && typeof ref[0] === 'number');
        const node = nodes[ref[0]];
        check(node?.anchor === anchor + '/' + JSON.stringify(key));
        delete node.anchor;
        return node;
    };
    const items = container('items');
    check(items.kind === 'object' && items.prototype === 'Object');
    check(container('freeItems').kind === 'array');
    const entries: Entries = items.properties.map(([key, value]) => {
        const id = Number(key);
        check(Number.isSafeInteger(id) && id >= 0 && String(id) === key);
        return [id, value];
    });
    nodes[index] = {kind: 'map', anchor, entries};
}

function migrateGeTargetRegisters(nodes: Node[], bindings: StateBindings, bufferSizes: Map<number, number>) {
    const gpuAnchor = '/"gpu"', key = 'trackedTargetRegisters';
    const anchor = gpuAnchor + '/' + JSON.stringify(key);
    const gpu = nodes.find(node => node.anchor === gpuAnchor);
    if (gpu?.kind !== 'object') return;
    const ref = gpu.properties.find(([name]) => name === key)?.[1];
    const live = bindings.objects.get(anchor);
    if (!(live instanceof Uint32Array)) return;
    if (ref === undefined) {
        // The oldest states predate the cache. Restore would otherwise delete
        // the live fields and the first draw would try to write to a missing view.
        const bufferId = nodes.length;
        nodes.push(
            {kind: 'buffer', anchor: anchor + '/buffer', size: live.byteLength, pages: []},
            {kind: 'view', anchor, type: 'Uint32Array', buffer: [bufferId], offset: 0, length: live.length},
        );
        gpu.properties = gpu.properties.filter(([name]) => name !== 'trackedTargetSprite' && name !== 'trackedTargetTranslation');
        gpu.properties.push([key, [bufferId + 1], 7], ['trackedTargetSprite', -1, 7], ['trackedTargetTranslation', -1, 7]);
        return;
    }
    const view = Array.isArray(ref) && typeof ref[0] === 'number' ? nodes[ref[0]] : undefined;
    if (view?.kind !== 'view' || view.anchor !== anchor || view.type !== 'Uint32Array' || view.offset !== 0 ||
        view.length !== 12 || live.length !== 15) return;
    const bufferId = Array.isArray(view.buffer) ? view.buffer[0] : undefined;
    check(typeof bufferId === 'number' && Number.isInteger(bufferId));
    const buffer = nodes[bufferId];
    check(buffer?.kind === 'buffer' && buffer.anchor === anchor + '/buffer' && buffer.size === 12 * Uint32Array.BYTES_PER_ELEMENT);
    // The old cache did not track the viewport of tall targets. Recheck it
    // on the next draw and keep reading the saved bytes at their old size.
    view.length = live.length;
    bufferSizes.set(bufferId, live.byteLength);
    const sprite = gpu.properties.find(([name]) => name === 'trackedTargetSprite');
    if (sprite) sprite[1] = -1;
}

// Earlier files captured the Wasm engine's backing objects with the guest
// bytes. Retain the GPRs and memory, then let the current launch supply its
// own instruction cache, register scratch and Wasm allocation.
function migrateCpuStorage(nodes: Node[], bindings: StateBindings) {
    const hostNodes = new Set<number>();
    const bufferSizes = new Map<number, number>();
    function reference(value: Value | undefined) {
        check(Array.isArray(value) && typeof value[0] === 'number' && Number.isInteger(value[0]) && nodes[value[0]]);
        return value[0];
    }
    function wasmBuffer(value: Value) {
        const index = reference(value), memory = nodes[index];
        check(memory.kind === 'wasm');
        hostNodes.add(index);
        const id = reference(memory.buffer);
        const buffer = nodes[id];
        check(buffer.kind === 'buffer');
        return {id, buffer, memory};
    }
    function rebindBuffer(buffer: Extract<Node, {kind: 'buffer'}>, owner: Node, anchor: string | undefined) {
        if (owner.anchor !== undefined && buffer.anchor === owner.anchor + '/buffer') {
            check(anchor !== undefined);
            buffer.anchor = anchor;
        }
    }
    for (const node of nodes) {
        if (node?.kind !== 'object') continue;
        const live = node.anchor === undefined ? undefined : bindings.objects.get(node.anchor);
        const prototype = bindings.prototype(node.prototype);
        if (live instanceof CpuState || prototype === CpuState.prototype) {
            const registers = node.properties.find(([name]) => name === 'wasmRegisters')?.[1];
            if (registers !== undefined && !(Array.isArray(registers) && registers[0] === 'undefined')) {
                const {id, buffer, memory} = wasmBuffer(registers);
                check(buffer.size === wasmPageSize);
                for (const name of ['gpr', 'gpr_f']) {
                    const view = nodes[reference(node.properties.find(([key]) => key === name)?.[1])];
                    check(view.kind === 'view' && reference(view.buffer) === id && view.offset === 0 && view.length === 32);
                }
                const gpr = node.anchor === undefined ? undefined : bindings.objects.get(node.anchor + '/"gpr"');
                rebindBuffer(buffer, memory, ArrayBuffer.isView(gpr) ? bindings.names.get(gpr.buffer) : undefined);
                bufferSizes.set(id, 32 * 4);
            }
            node.properties = node.properties.filter(([name]) => name !== 'wasmRegisters');
        } else if (live instanceof Memory || (prototype && Memory.prototype.isPrototypeOf(prototype))) {
            const layout = node.properties.find(([name]) => name === 'wasmLayout')?.[1];
            if (layout !== undefined && !(Array.isArray(layout) && layout[0] === 'undefined')) {
                const index = reference(layout), saved = nodes[index];
                check(saved.kind === 'object');
                const {memory, guestBase, guestSize, registerScratch} = Object.fromEntries(saved.properties);
                check(guestBase === guestMemoryBase && typeof guestSize === 'number' && Number.isSafeInteger(guestSize) && guestSize > 0);
                const {id, buffer, memory: hostMemory} = wasmBuffer(memory);
                const size = guestBase + guestSize;
                check(id === reference(node.properties.find(([name]) => name === 'buffer')?.[1]) &&
                    buffer.size === Math.ceil(size / wasmPageSize) * wasmPageSize);
                const scratch = reference(registerScratch), view = nodes[scratch];
                check(view.kind === 'view' && reference(view.buffer) === id && view.offset === 0 && view.length === 32);
                rebindBuffer(buffer, hostMemory, node.anchor === undefined ? undefined : node.anchor + '/"buffer"');
                hostNodes.add(index);
                hostNodes.add(scratch);
                bufferSizes.set(id, size);
            }
            node.properties = node.properties.filter(([name]) => name !== 'wasmLayout' && name !== 'triedWasmMemory');
        }
    }
    return {hostNodes, bufferSizes};
}

export function decodeState(data: ArrayBuffer, bindings: StateBindings, game: string, files?: ReadonlyMap<number, VfsEntry>,
                            requiredVram?: ReturnType<Memory['physicalViewRange']>) {
    const {nodes, display, start, time, vblankEnd} = stateHeader(data, game);
    migrateGeCallbacks(nodes);
    const {hostNodes, bufferSizes} = migrateCpuStorage(nodes, bindings);
    migrateGeTargetRegisters(nodes, bindings, bufferSizes);
    const {exports: nativeExports, retiredProviders} = bindNativeExports(nodes, bindings);
    const objects: object[] = [];
    const actions: (() => void)[] = [];
    const assigned = new Set<object>();
    // A view can reference a register buffer before the memory that owns it.
    const newWasmMemories = new Map<number, number>();
    nodes.forEach((node, index) => {
        if (node?.kind !== 'wasm' || node.anchor !== undefined || hostNodes.has(index)) return;
        check(Array.isArray(node.buffer) && typeof node.buffer[0] === 'number');
        const [bufferId] = node.buffer;
        const buffer = nodes[bufferId];
        check(Number.isInteger(bufferId) && buffer?.kind === 'buffer' && buffer.anchor === undefined &&
            !newWasmMemories.has(bufferId));
        newWasmMemories.set(bufferId, index);
    });
    let cursor = start;
    let bufferBytes = 0;
    let restoresVram = !requiredVram;

    function read(value: Value): any {
        if (!Array.isArray(value)) {
            check(value === null || ['string', 'number', 'boolean'].includes(typeof value));
            return value;
        }
        const [key] = value;
        if (typeof key === 'number') {
            check(Number.isInteger(key) && key >= 0 && key < nodes.length);
            return create(key);
        }
        switch (key) {
            case 'undefined': return undefined;
            case '-0': return -0;
            case 'NaN': return NaN;
            case 'Infinity': return Infinity;
            case '-Infinity': return -Infinity;
            default: throw new Error('Invalid save state value.');
        }
    }

    function create(index: number): object {
        check(!hostNodes.has(index));
        const existing = objects[index];
        if (existing) return existing;
        const node = nodes[index];
        // Older quick saves reference the canvas by the previous renderer's name.
        const name = node.anchor === '<webglCanvas>' ? '<webgpuCanvas>' : node.anchor;
        const anchor = nativeExports.get(index) ?? (name === undefined ? undefined : bindings.objects.get(name));
        check(node.anchor === undefined || anchor !== undefined);
        switch (node.kind) {
            case 'reference':
                check(anchor && bindings.external.has(anchor));
                return objects[index] = anchor;
            case 'cardFile': {
                const file = files?.get(index);
                check(file instanceof StorageVfsEntry && file.openPath === node.path);
                return objects[index] = file;
            }
            case 'callback':
                check(!anchor);
                return objects[index] = restoreStateCallback(node.name, () => read(node.parameters));
            case 'buffer': {
                check(Number.isSafeInteger(node.size) && node.size >= 0);
                bufferBytes += node.size;
                check(bufferBytes <= maxBufferBytes);
                const wasmIndex = newWasmMemories.get(index);
                if (wasmIndex !== undefined) {
                    const pages = node.size / wasmPageSize;
                    check(typeof WebAssembly !== 'undefined' && Number.isInteger(pages));
                    const memory = new WebAssembly.Memory({initial: pages, maximum: pages});
                    objects[wasmIndex] = memory;
                    return objects[index] = memory.buffer;
                }
                const size = bufferSizes.get(index) ?? node.size;
                const buffer = anchor ?? new ArrayBuffer(size);
                check(ArrayBufferUtils.isBuffer(buffer) && savedBufferLength(buffer) === size);
                return objects[index] = buffer;
            }
            case 'wasm': {
                check(node.buffer instanceof Array && typeof node.buffer[0] === 'number');
                const buffer = read(node.buffer);
                const memory = anchor ?? objects[index];
                check(memory instanceof WebAssembly.Memory && memory.buffer === buffer);
                return objects[index] = memory;
            }
            case 'view': {
                const view = views.get(node.type);
                const buffer = read(node.buffer);
                check(view && ArrayBufferUtils.isBuffer(buffer));
                check(Number.isSafeInteger(node.offset) && Number.isSafeInteger(node.length) && node.offset >= 0 && node.length >= 0);
                if (anchor) {
                    check(ArrayBuffer.isView(anchor) && anchor.constructor === view && anchor.buffer === buffer &&
                        anchor.byteOffset === node.offset && (anchor instanceof DataView ? anchor.byteLength : (anchor as Uint8Array).length) === node.length);
                    return objects[index] = anchor;
                }
                return objects[index] = new view(buffer, node.offset, node.length);
            }
            case 'date':
                check(!anchor || anchor instanceof Date);
                return objects[index] = anchor ?? new Date(0);
            case 'array':
                check(!anchor || Array.isArray(anchor));
                return objects[index] = anchor ?? [];
            case 'map':
                check(!anchor || anchor instanceof Map);
                return objects[index] = anchor ?? new Map();
            case 'weakmap':
                check(!anchor || anchor instanceof WeakMap);
                return objects[index] = anchor ?? new WeakMap();
            case 'set':
                check(!anchor || anchor instanceof Set);
                return objects[index] = anchor ?? new Set();
            case 'object': {
                const prototype = node.prototype === '' ? null : bindings.prototype(node.prototype);
                const launchPrototype = anchor && Object.getPrototypeOf(anchor);
                // Earlier versions stored esbuild's constructor name even for objects the new launch already owns.
                if (anchor && launchPrototype !== prototype && !node.prototype.includes('.') && launchPrototype?.constructor?.name &&
                    launchTypeName(launchPrototype.constructor.name) === launchTypeName(node.prototype)) return objects[index] = anchor;
                check(prototype !== undefined && (!anchor || Object.getPrototypeOf(anchor) === prototype));
                return objects[index] = anchor ?? Object.create(prototype);
            }
            default: throw new Error('Unknown save state object.');
        }
    }

    for (let index = 0; index < nodes.length; index++) {
        // The current registration catalog replaces these references. Any
        // live object that still reads one must find its anchor as usual.
        if (retiredProviders.has(index) || hostNodes.has(index)) continue;
        const node = nodes[index];
        const target = create(index);
        check(!assigned.has(target) && (node.kind === 'reference' || !bindings.external.has(target)));
        assigned.add(target);
        if (nativeExports.has(index)) continue;
        switch (node.kind) {
            case 'cardFile':
                if (node.truncatedContent !== undefined) {
                    const content = read(node.truncatedContent);
                    check(target instanceof StorageVfsEntry && content instanceof Uint8Array);
                    target.truncatedContent = content;
                }
                break;
            case 'array':
            case 'object': {
                check(node.kind !== 'array' || (Number.isSafeInteger(node.length) && node.length >= 0 && node.length <= 0xffffffff));
                const properties = new Map(node.properties.map(([key, value, flags]) => {
                    check(typeof key === 'string' && (node.kind !== 'array' || key !== 'length') && Number.isInteger(flags) && flags >= 0 && flags <= 7);
                    if (key === 'webglcanvas' && Array.isArray(value) && typeof value[0] === 'number' &&
                        nodes[value[0]]?.anchor === '<webglCanvas>') key = 'webgpuCanvas';
                    return [key, {value: read(value), writable: !!(flags & 1), enumerable: !!(flags & 2), configurable: !!(flags & 4)}];
                }));
                // Baseline properties can include readonly data from frozen constants.
                for (const key of Reflect.ownKeys(target)) {
                    const old = Object.getOwnPropertyDescriptor(target, key)!;
                    if (node.kind === 'array' && key === 'length') continue;
                    check(typeof key === 'string');
                    const next = properties.get(key);
                    check(old.configurable || (next && 'value' in old && !next.configurable && old.enumerable === next.enumerable &&
                        (old.writable || (!next.writable && Object.is(old.value, next.value)))));
                }
                check(Object.isExtensible(target) || Array.from(properties.keys()).every(key => Object.prototype.hasOwnProperty.call(target, key)));
                actions.push(() => {
                    for (const key of Object.getOwnPropertyNames(target)) {
                        if (!properties.has(key) && (node.kind !== 'array' || key !== 'length')) Reflect.deleteProperty(target, key);
                    }
                    for (const [key, descriptor] of properties) Object.defineProperty(target, key, descriptor);
                    if (node.kind === 'array') (target as unknown[]).length = node.length;
                });
                break;
            }
            case 'buffer': {
                const pages = node.pages.map(([offset, size]) => {
                    check(Number.isSafeInteger(offset) && Number.isSafeInteger(size) &&
                        offset >= 0 && size >= 0 && offset + size <= node.size && cursor + size <= data.byteLength);
                    const bytes = new Uint8Array(data, cursor, size);
                    cursor += size;
                    return {offset, bytes};
                });
                // Shared worker memory can have unsaved host data after the guest bytes.
                const size = bufferSizes.get(index) ?? node.size;
                if (requiredVram && target === requiredVram.buffer && size >= requiredVram.end) restoresVram = true;
                actions.push(() => {
                    const buffer = new Uint8Array(target as ArrayBufferLike, 0, size);
                    buffer.fill(0);
                    for (const {offset, bytes} of pages) {
                        if (offset >= size) continue;
                        buffer.set(offset + bytes.length <= size ? bytes : bytes.subarray(0, size - offset), offset);
                    }
                });
                break;
            }
            case 'date': {
                const time = read(node.time);
                check(typeof time === 'number');
                actions.push(() => (target as Date).setTime(time));
                break;
            }
            case 'map':
            case 'weakmap': {
                const entries = node.entries.map(([key, value]) => [read(key), read(value)] as const);
                if (node.kind === 'weakmap') {
                    check(entries.every(([key]) => key !== null && (typeof key === 'object' || typeof key === 'function')));
                    actions.push(() => {
                        const map = target as WeakMap<object, unknown>;
                        for (const key of objects) map.delete(key);
                        for (const [key, value] of entries) map.set(key, value);
                    });
                } else {
                    actions.push(() => {
                        const map = target as Map<unknown, unknown>;
                        map.clear();
                        for (const [key, value] of entries) map.set(key, value);
                    });
                }
                break;
            }
            case 'set': {
                const values = node.values.map(read);
                actions.push(() => {
                    const set = target as Set<unknown>;
                    set.clear();
                    for (const value of values) set.add(value);
                });
                break;
            }
            case 'callback':
                read(node.parameters);
                break;
        }
    }
    check(cursor === data.byteLength && restoresVram);
    return {time, vblankEnd, frame: read(display) as DisplayFrameState | undefined,
        restore: () => actions.forEach(apply => apply())};
}
