import {InvalidatableCpuFunction, InstructionCache} from "../core/cpu/cpu_core";
import {PspControllerContributor} from "../core/controller";
import {BaseAsyncStream} from "../global/stream";
import {getStateCallback} from "../global/state_callback";
import {ArrayBufferUtils} from "../global/utils";
import {MyStorage} from "../hle/vfs/indexeddb";

// HLE functions and wait callbacks close over live objects. Restore those objects
// in place so their references, including aliased register and memory views, survive.
export class SaveState {
    private readonly restoreActions: (() => void)[] = [];

    constructor(root: object, liveObjects: readonly unknown[]) {
        const visited = new Set(liveObjects);
        const objects = new Set<object>();
        const buffers: ArrayBufferLike[] = [];
        const weakMaps: WeakMap<object, unknown>[] = [];
        const visit = (value: unknown) => {
            if (value === null || (typeof value !== 'object' && typeof value !== 'function') || visited.has(value)) return;
            visited.add(value);
            if (typeof value === 'function') {
                visit(getStateCallback(value)?.parameters());
                return;
            }

            if (value instanceof InstructionCache || value instanceof InvalidatableCpuFunction ||
                value instanceof BaseAsyncStream || value instanceof Promise || value instanceof PspControllerContributor || value instanceof MyStorage ||
                (typeof CanvasRenderingContext2D !== 'undefined' && value instanceof CanvasRenderingContext2D) ||
                (typeof OffscreenCanvasRenderingContext2D !== 'undefined' && value instanceof OffscreenCanvasRenderingContext2D) ||
                (typeof ImageData !== 'undefined' && value instanceof ImageData)) return;

            objects.add(value);
            if (value instanceof WeakMap) {
                weakMaps.push(value);
                return;
            }
            if (ArrayBuffer.isView(value)) {
                visit(value.buffer);
                return;
            }
            if (ArrayBufferUtils.isBuffer(value)) {
                buffers.push(value);
                return;
            }
            if (value instanceof WebAssembly.Memory) {
                visit(value.buffer);
                return;
            }
            if (value instanceof Date) {
                const time = value.getTime();
                this.restoreActions.push(() => value.setTime(time));
                return;
            }
            if (value instanceof Map) {
                const entries = Array.from(value);
                for (const [key, entry] of entries) {
                    visit(key);
                    visit(entry);
                }
                this.restoreActions.push(() => {
                    value.clear();
                    for (const [key, entry] of entries) value.set(key, entry);
                });
                return;
            }
            if (value instanceof Set) {
                const entries = Array.from(value);
                entries.forEach(visit);
                this.restoreActions.push(() => {
                    value.clear();
                    for (const entry of entries) value.add(entry);
                });
                return;
            }

            const target = value as object;
            const descriptors = Object.getOwnPropertyDescriptors(target);
            for (const key of Reflect.ownKeys(descriptors)) {
                visit(Reflect.get(descriptors, key).value);
            }
            this.restoreActions.push(() => {
                for (const key of Reflect.ownKeys(target)) {
                    if (!Object.prototype.hasOwnProperty.call(descriptors, key)) Reflect.deleteProperty(target, key);
                }
                Object.defineProperties(target, descriptors);
            });
        };
        visit(root);
        // Guest threads, file handles and partitions are also used as weak keys.
        let count = 0;
        while (count !== objects.size) {
            count = objects.size;
            for (const map of weakMaps) for (const key of objects) visit(map.get(key));
        }
        for (const map of weakMaps) {
            const entries = Array.from(objects).filter(key => map.has(key)).map(key => [key, map.get(key)] as const);
            this.restoreActions.push(() => {
                for (const key of objects) map.delete(key);
                for (const [key, value] of entries) map.set(key, value);
            });
        }
        for (const buffer of buffers) this.restoreActions.push(saveBuffer(buffer));
    }

    restore() {
        this.restoreActions.forEach(restore => restore());
    }
}

function saveBuffer(buffer: ArrayBufferLike) {
    const bytes = new Uint8Array(buffer);
    if (buffer.byteLength < 4 * 1024 * 1024 || buffer.byteLength % 4 !== 0) {
        const copy = bytes.slice();
        return () => bytes.set(copy);
    }

    // The fast PSP memory backend leaves large address ranges zero-filled.
    const pageSize = 4096;
    const words = new Uint32Array(buffer);
    const pages: { offset: number; bytes: Uint8Array }[] = [];
    for (let offset = 0; offset < bytes.length; offset += pageSize) {
        const end = Math.min(offset + pageSize, bytes.length);
        for (let index = offset / 4; index < end / 4; index++) {
            if (words[index] === 0) continue;
            pages.push({ offset, bytes: bytes.slice(offset, end) });
            break;
        }
    }
    return () => {
        bytes.fill(0);
        for (const page of pages) bytes.set(page.bytes, page.offset);
    };
}
