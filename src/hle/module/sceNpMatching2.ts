import type {EmulatorContext} from '../../emu/context';
import {readMatchingDirectory} from '../../format/np_matching_directory';
import {AcceptCallbacks, Compensate, WaitingThreadInfo} from '../../global/utils';
import {SceKernelErrors} from '../SceKernelErrors';
import {OutOfMemoryError, type MemoryPartition} from '../manager/memory';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, THREAD, U32} from '../utils';
import {sceHttp} from './sceHttp';

const poolHeaderSize = 0x20;
const contextSize = 0x44;
const contextLimit = 7;
const directoryHost = 'static-resource.np.community.playstation.net';
const directoryAgent = 'PS3Community-agent/1.0.0 libhttp/1.0.0';
const directoryTimeout = 20_000_000;
const directoryLimit = 64 * 1024;
const discoveries = new WeakMap<MemoryPartition, () => void>();

const enum MatchingError {
    OutOfMemory = 0x80550C01,
    AlreadyInitialized = 0x80550C02,
    NotInitialized = 0x80550C03,
    ContextMax = 0x80550C04,
    ContextNotFound = 0x80550C06,
    ContextAlreadyStarted = 0x80550C07,
    ContextNotStarted = 0x80550C08,
    InvalidArgument = 0x80550C0A,
    InvalidContextId = 0x80550C0B,
    Aborted = 0x80550C2F,
    NoSuchTitle = 0x805508A6,
}

export class sceNpMatching2 {
    private pool?: MemoryPartition;
    private contexts?: Map<number, MemoryPartition>;
    private directories?: Map<number, {title: string; servers?: number[]}>;
    private peakUsage?: number;

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x2E61F6E1, 150)
    @I32 sceNpMatching2Init(@I32 size: number, @I32 _priority: number, @I32 _affinity: number, @I32 _stackSize: number) {
        if (this.pool) return MatchingError.AlreadyInitialized;
        if (size <= poolHeaderSize) return MatchingError.InvalidArgument;
        try {
            this.pool = this.context.memoryManager.userPartition.allocateLow(size, 'NP Matching2 pool', poolHeaderSize);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return MatchingError.OutOfMemory;
            throw error;
        }
        return 0;
    }

    @nativeFunction(0x8BF37D8C, 150)
    @I32 sceNpMatching2Term() {
        if (!this.pool) return MatchingError.NotInitialized;
        for (const block of this.contexts?.values() ?? []) this.cancelDiscovery(block);
        this.pool.deallocate();
        this.pool = undefined;
        this.contexts = undefined;
        this.directories = undefined;
        this.peakUsage = undefined;
        return 0;
    }

    @nativeFunction(0x5030CC53, 150)
    @I32 sceNpMatching2CreateContext(@U32 communicationId: number, @U32 passphrase: number,
        @U32 output: number, @I32 _options: number) {
        const pool = this.pool;
        if (!pool) return MatchingError.NotInitialized;
        const {memory} = this.context;
        if ((output & 1) !== 0 || !memory.isValidRange(output, 2) ||
            !memory.isValidRange(communicationId, 12) || !memory.isValidRange(passphrase, 128)) {
            return MatchingError.InvalidArgument;
        }

        let id = 1;
        while (this.contexts?.has(id)) id++;
        if (id > contextLimit) return MatchingError.ContextMax;
        const start = pool.low + poolHeaderSize + (id - 1) * contextSize;
        if (start + contextSize > pool.high) return MatchingError.OutOfMemory;

        const block = pool.allocateSet(contextSize, start, 'NP Matching2 context');
        memory.memset(block.low, 0, block.size);
        const contexts = this.contexts ??= new Map();
        contexts.set(id, block);
        const title = memory.getPointerStream(communicationId, 9)!.readString(9);
        if (/^[A-Za-z0-9]{9}$/.test(title)) (this.directories ??= new Map()).set(id, {title});
        this.peakUsage = Math.max(this.peakUsage ?? 0, contexts.size * contextSize);
        memory.writeInt16(output, id);
        return 0;
    }

    @nativeFunction(0x3DE70241, 150)
    @I32 sceNpMatching2DestroyContext(@I32 id: number) {
        const block = this.getContext(id);
        if (typeof block === 'number') return block;
        this.cancelDiscovery(block);
        block.deallocate();
        this.contexts!.delete(id);
        this.directories?.delete(id);
        return 0;
    }

    @nativeFunction(0x190FF903, 150)
    @I32 sceNpMatching2ContextStart(@I32 id: number, @THREAD thread: Thread) {
        const block = this.getContext(id);
        if (typeof block === 'number') return block;
        const directory = this.directories?.get(id);
        if (directory?.servers || discoveries.has(block)) return MatchingError.ContextAlreadyStarted;
        if (!directory || !this.context.netManager?.lan?.lease) return MatchingError.NoSuchTitle;

        const title = directory.title + '_00';
        const url = new URL(`http://${directoryHost}/np/resource/psp-title/${title}/matching/${title}-matching.xml`);
        const http = this.context.moduleManager.getByName('sceHttp').getInstance(sceHttp)!;
        const request = http.getPublicResource(url, directoryAgent, directoryLimit, directoryTimeout, thread);
        if (typeof request === 'number') {
            return request === SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT ? request : MatchingError.NoSuchTitle;
        }
        discoveries.set(block, request.cancel);
        const result = request.body.then(bytes => {
            if (discoveries.get(block) !== request.cancel) return MatchingError.Aborted;
            discoveries.delete(block);
            if (!bytes) return MatchingError.NoSuchTitle;
            directory.servers = readMatchingDirectory(new TextDecoder().decode(bytes), title);
            return directory.servers ? 0 : MatchingError.NoSuchTitle;
        });
        return new WaitingThreadInfo('sceNpMatching2ContextStart', request.owner, result, AcceptCallbacks.NO, Compensate.NO,
            () => this.cancelDiscovery(block));
    }

    @nativeFunction(0x2B3892FC, 150)
    @I32 sceNpMatching2ContextStop(@I32 id: number) {
        const block = this.getContext(id);
        if (typeof block === 'number') return block;
        const directory = this.directories?.get(id);
        if (!directory?.servers && !discoveries.has(block)) return MatchingError.ContextNotStarted;
        this.cancelDiscovery(block);
        if (directory) directory.servers = undefined;
        return 0;
    }

    @nativeFunction(0xF47342FC, 150)
    @I32 sceNpMatching2GetServerIdListLocal(@I32 id: number, @U32 output: number, @I32 count: number) {
        const block = this.getContext(id);
        if (typeof block === 'number') return block;
        const servers = this.directories?.get(id)?.servers;
        if (!servers) return MatchingError.ContextNotStarted;
        if (!count) return 0;
        const {memory} = this.context;
        if (count < 0 || (output & 1) || !memory.isValidRange(output, count * 2)) return MatchingError.InvalidArgument;
        const written = Math.min(count, servers.length);
        for (let index = 0; index < written; index++) memory.writeInt16(output + index * 2, servers[index]);
        return written;
    }

    private getContext(id: number) {
        if (!this.pool) return MatchingError.NotInitialized;
        if (id < 1 || id > contextLimit) return MatchingError.InvalidContextId;
        return this.contexts?.get(id) ?? MatchingError.ContextNotFound;
    }

    private cancelDiscovery(block: MemoryPartition) {
        const cancel = discoveries.get(block);
        discoveries.delete(block);
        cancel?.();
    }

    @nativeFunction(0x22F38DAF, 150)
    @I32 sceNpMatching2GetMemoryStat(@U32 output: number) {
        if (!this.pool) return MatchingError.NotInitialized;
        const {memory} = this.context;
        if ((output & 3) !== 0 || !memory.isValidRange(output, 12)) return MatchingError.InvalidArgument;
        const capacity = this.pool.size - poolHeaderSize;
        memory.writeInt32(output, capacity);
        memory.writeInt32(output + 4, this.peakUsage ?? 0);
        memory.writeInt32(output + 8, this.pool.getTotalFreeMemory() - poolHeaderSize);
        return 0;
    }
}
