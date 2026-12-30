import type {EmulatorContext} from '../../emu/context';
import type {CpuState} from '../../core/cpu/cpu_core';
import {readMatchingDirectory, type MatchingServerStatus} from '../../format/np_matching_directory';
import {registerStateCallback} from '../../global/state_callback';
import {AcceptCallbacks, Compensate, WaitingThreadInfo} from '../../global/utils';
import {SceKernelErrors} from '../SceKernelErrors';
import {OutOfMemoryError, type MemoryPartition} from '../manager/memory';
import type {Thread} from '../manager/thread';
import {CPUSTATE, I32, nativeFunction, THREAD, U32} from '../utils';
import {sceHttp} from './sceHttp';

const poolHeaderSize = 0x20;
const contextSize = 0x44;
const contextLimit = 7;
const directoryHost = 'static-resource.np.community.playstation.net';
const directoryAgent = 'PS3Community-agent/1.0.0 libhttp/1.0.0';
const directoryTimeout = 20_000_000;
const directoryLimit = 64 * 1024;
const serverInfoEvent = 1;
const worldInfoListEvent = 2;
const createRoomEvent = 0x0101;
const joinRoomEvent = 0x0102;
const leaveRoomEvent = 0x0103;
const searchRoomEvent = 0x0106;
const resultSize = 4;
const requestOptionsSize = 16;
const requestDelay = 1000;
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

const enum RequestError {
    NotInitialized = 0x80550C02,
    OutOfMemory = 0x80550C03,
    ContextNotFound = 0x80550C07,
    ContextNotStarted = 0x80550C09,
    ServerNotFound = 0x80550C0A,
    ServerNotAvailable = 0x80550C0E,
    RequestNotFound = 0x80550C17,
    RequestAborted = 0x80550C18,
    InvalidContextId = 0x80550CBE,
    InvalidServerId = 0x80550CBF,
    InvalidRoomId = 0x80550CC2,
    InvalidRequestParameter = 0x80550CCA,
}

interface MatchingDirectory {
    title: string;
    servers?: number[];
    statuses?: Map<number, MatchingServerStatus | undefined>;
}

interface RequestOptions {
    callback: number;
    argument: number;
    gp: number;
}

interface MatchingRequest {
    contextId: number;
    options: RequestOptions;
    data: MemoryPartition;
    event?: number;
    error?: RequestError;
    aborted?: boolean;
    cancelWake?: () => void;
}

export class sceNpMatching2 {
    // Keep the original callback identifiers for pending requests in existing save states.
    private static readonly queueResult = registerStateCallback('npMatching2.queueServerInfo', (
        {module, requestId}: {module: sceNpMatching2; requestId: number},
    ) => module.queueResult(requestId));
    private static readonly deliverResult = registerStateCallback('npMatching2.deliverServerInfo', (
        {module, requestId}: {module: sceNpMatching2; requestId: number}, thread: Thread,
    ) => module.deliverResult(requestId, thread));

    private pool?: MemoryPartition;
    private contexts?: Map<number, MemoryPartition>;
    private directories?: Map<number, MatchingDirectory>;
    private defaultOptions?: Map<number, RequestOptions>;
    private requests?: Map<number, MatchingRequest>;
    private nextRequestId?: number;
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
        this.cancelRequests();
        this.pool.deallocate();
        this.pool = undefined;
        this.contexts = undefined;
        this.directories = undefined;
        this.defaultOptions = undefined;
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
        const slot = pool.childPartitions.find(part => !part.allocated && part.contains(start));
        if (!slot || start + contextSize > slot.high) return MatchingError.OutOfMemory;

        const block = pool.allocateSet(contextSize, start, 'NP Matching2 context');
        memory.memset(block.low, 0, block.size);
        const contexts = this.contexts ??= new Map();
        contexts.set(id, block);
        const title = memory.getPointerStream(communicationId, 9)!.readString(9);
        if (/^[A-Za-z0-9]{9}$/.test(title)) (this.directories ??= new Map()).set(id, {title});
        this.updatePeakUsage(pool);
        memory.writeInt16(output, id);
        return 0;
    }

    @nativeFunction(0x3DE70241, 150)
    @I32 sceNpMatching2DestroyContext(@I32 id: number) {
        const block = this.getContext(id);
        if (typeof block === 'number') return block;
        this.cancelDiscovery(block);
        this.cancelRequests(id);
        block.deallocate();
        this.contexts!.delete(id);
        this.directories?.delete(id);
        this.defaultOptions?.delete(id);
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
            const servers = readMatchingDirectory(new TextDecoder().decode(bytes), title);
            if (!servers) return MatchingError.NoSuchTitle;
            directory.servers = [...servers.keys()];
            directory.statuses = servers;
            return 0;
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
        this.cancelRequests(id);
        if (directory) {
            directory.servers = undefined;
            directory.statuses = undefined;
        }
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

    @nativeFunction(0x631682CC, 150)
    @I32 sceNpMatching2SetDefaultRequestOptParam(@I32 id: number, @U32 address: number, @CPUSTATE state: CpuState) {
        const error = this.checkRequestContext(id);
        if (error !== undefined) return error;
        const options = this.readRequestOptions(address, state.GP);
        if (!options) return RequestError.InvalidRequestParameter;
        (this.defaultOptions ??= new Map()).set(id, options);
        return 0;
    }

    @nativeFunction(0x4EE3A8EC, 150)
    @I32 sceNpMatching2GetServerInfo(@I32 id: number, @U32 server: number, @U32 optionsAddress: number,
        @U32 assigned: number, @CPUSTATE state: CpuState) {
        return this.requestServer(id, server, optionsAddress, assigned, state.GP, serverInfoEvent);
    }

    @nativeFunction(0xA53E7C69, 150)
    @I32 sceNpMatching2GetWorldInfoList(@I32 id: number, @U32 server: number, @U32 optionsAddress: number,
        @U32 assigned: number, @CPUSTATE state: CpuState) {
        return this.requestServer(id, server, optionsAddress, assigned, state.GP, worldInfoListEvent);
    }

    @nativeFunction(0x81C13E6D, 150)
    @I32 sceNpMatching2SearchRoom(@I32 id: number, @U32 parameters: number, @U32 options: number,
        @U32 assigned: number, @CPUSTATE state: CpuState) {
        return this.requestRoom(id, parameters, 56, options, assigned, state.GP, searchRoomEvent);
    }

    @nativeFunction(0xAAD0946A, 150)
    @I32 sceNpMatching2CreateJoinRoom(@I32 id: number, @U32 parameters: number, @U32 options: number,
        @U32 _callbackOptions: number, @U32 _extraOptions: number, @U32 assigned: number, @CPUSTATE state: CpuState) {
        return this.requestRoom(id, parameters, 112, options, assigned, state.GP, createRoomEvent);
    }

    @nativeFunction(0x7BBFC427, 150)
    @I32 sceNpMatching2JoinRoom(@I32 id: number, @U32 parameters: number, @U32 options: number,
        @U32 _callbackOptions: number, @U32 _extraOptions: number, @U32 assigned: number, @CPUSTATE state: CpuState) {
        return this.requestRoom(id, parameters, 48, options, assigned, state.GP, joinRoomEvent);
    }

    @nativeFunction(0xC870535A, 150)
    @I32 sceNpMatching2LeaveRoom(@I32 id: number, @U32 parameters: number, @U32 options: number,
        @U32 assigned: number, @CPUSTATE state: CpuState) {
        return this.requestRoom(id, parameters, 32, options, assigned, state.GP, leaveRoomEvent);
    }

    private requestRoom(id: number, parameters: number, size: number, optionsAddress: number, assigned: number, gp: number,
        event: number) {
        const error = this.checkRequestContext(id);
        if (error !== undefined) return error;
        if (!this.directories?.get(id)?.servers) return RequestError.ContextNotStarted;
        const {memory} = this.context;
        if ((parameters & 3) || !memory.isValidRange(parameters, size) ||
            (assigned && ((assigned & 3) || !memory.isValidRange(assigned, 4)))) return RequestError.InvalidRequestParameter;
        if ((event === joinRoomEvent || event === leaveRoomEvent) && !(memory.lwu(parameters) || memory.lwu(parameters + 4))) {
            return RequestError.InvalidRoomId;
        }
        const options = optionsAddress ? this.readRequestOptions(optionsAddress, gp) : this.defaultOptions?.get(id);
        if (!options) return RequestError.InvalidRequestParameter;
        // The public title directory provides no connection to a room agent.
        return this.submitRequest(id, options, assigned, event, 0, RequestError.ServerNotAvailable);
    }

    private requestServer(id: number, server: number, optionsAddress: number, assigned: number, gp: number, event: number) {
        const error = this.checkRequestContext(id);
        if (error !== undefined) return error;
        const directory = this.directories?.get(id);
        if (!directory?.servers) return RequestError.ContextNotStarted;
        const {memory} = this.context;
        if ((server & 1) || !memory.isValidRange(server, 2) ||
            (assigned && ((assigned & 3) || !memory.isValidRange(assigned, 4)))) return RequestError.InvalidRequestParameter;
        const serverId = memory.lhu(server);
        if (!serverId) return RequestError.InvalidServerId;
        if (!directory.servers.includes(serverId)) return RequestError.ServerNotFound;
        const status = directory.statuses?.get(serverId);
        if (event === serverInfoEvent && status === undefined) return RequestError.ServerNotAvailable;
        const options = optionsAddress ? this.readRequestOptions(optionsAddress, gp) : this.defaultOptions?.get(id);
        if (!options) return RequestError.InvalidRequestParameter;
        if (event === worldInfoListEvent) {
            // The public directory advertises agents. World data requires a matching service.
            return this.submitRequest(id, options, assigned, event, 0, RequestError.ServerNotAvailable);
        }
        return this.submitRequest(id, options, assigned, event, serverId | status! << 16);
    }

    private submitRequest(id: number, options: RequestOptions, assigned: number, event: number, payload: number,
        error?: RequestError) {
        const {memory, threadManager} = this.context;
        const requestId = this.nextRequestId ?? 1;
        if (requestId > 0xffffffff) return RequestError.OutOfMemory;
        const pool = this.pool!;
        let data;
        try {
            data = pool.allocateHigh(resultSize, 'NP Matching2 request', 4);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return RequestError.OutOfMemory;
            throw error;
        }
        this.updatePeakUsage(pool);
        this.nextRequestId = requestId + 1;
        const request: MatchingRequest = {contextId: id, options, data, event, error};
        if (error === undefined) memory.writeInt32(data.low, payload);
        if (assigned) memory.writeInt32(assigned, requestId);
        (this.requests ??= new Map()).set(requestId, request);
        request.cancelWake = threadManager.clock.schedule(requestDelay, sceNpMatching2.queueResult({module: this, requestId}));
        return 0;
    }

    @nativeFunction(0xFADBA9DB, 150)
    @I32 sceNpMatching2AbortRequest(@U32 requestId: number) {
        if (!this.pool) return RequestError.NotInitialized;
        const request = this.requests?.get(requestId);
        if (!request) return RequestError.RequestNotFound;
        request.aborted = true;
        return 0;
    }

    private checkRequestContext(id: number) {
        if (!this.pool) return RequestError.NotInitialized;
        if (id < 1 || id > contextLimit) return RequestError.InvalidContextId;
        if (!this.contexts?.has(id)) return RequestError.ContextNotFound;
    }

    private readRequestOptions(address: number, gp: number): RequestOptions | undefined {
        const {memory} = this.context;
        if ((address & 3) || !memory.isValidRange(address, requestOptionsSize)) return;
        const callback = memory.lwu(address);
        if ((callback & 3) || !memory.isValidRange(callback, 4)) return;
        return {callback, argument: memory.lwu(address + 4), gp};
    }

    private queueResult(requestId: number) {
        const request = this.requests?.get(requestId);
        if (!request) return;
        request.cancelWake = undefined;
        this.context.callbackManager.deferAction(sceNpMatching2.deliverResult({module: this, requestId}));
    }

    private deliverResult(requestId: number, thread: Thread) {
        const request = this.requests?.get(requestId);
        if (!request) return;
        this.requests!.delete(requestId);
        const {callback, argument, gp} = request.options;
        const error = request.aborted ? RequestError.RequestAborted : request.error ?? 0;
        try {
            this.context.interop.execute(thread.state, callback,
                [request.contextId, requestId, request.event ?? serverInfoEvent, error, error ? 0 : request.data.low, argument], gp);
        } finally {
            request.data.deallocate();
        }
    }

    private cancelRequests(contextId?: number) {
        for (const [id, request] of this.requests ?? []) {
            if (contextId !== undefined && request.contextId !== contextId) continue;
            this.requests!.delete(id);
            request.cancelWake?.();
            request.data.deallocate();
        }
    }

    private updatePeakUsage(pool: MemoryPartition) {
        this.peakUsage = Math.max(this.peakUsage ?? 0, pool.size - pool.getTotalFreeMemory());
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
