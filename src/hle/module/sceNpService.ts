import type {EmulatorContext} from '../../emu/context';
import {OutOfMemoryError, type MemoryPartition} from '../manager/memory';
import {I32, nativeFunction, U32} from '../utils';

const enum ServiceError {
    AlreadyInitialized = 0x80550501,
    NotInitialized = 0x80550502,
    InvalidArgument = 0x80550503,
    OutOfMemory = 0x80550504,
}

const enum RosterError {
    NotInitialized = 0x80550A02,
    OutOfMemory = 0x80550A03,
    InvalidArgument = 0x80550A04,
    Aborted = 0x80550A05,
    IdNotAvailable = 0x80550A06,
    Offline = 0x80550A07,
}

const enum LookupError {
    NotInitialized = 0x80550702,
    OutOfMemory = 0x80550703,
    InvalidArgument = 0x80550704,
    NoLogin = 0x80550705,
    TooManyObjects = 0x80550706,
    Aborted = 0x80550707,
    InvalidId = 0x8055070E,
}

interface ServiceRequest {
    block: MemoryPartition;
    aborted: boolean;
}

// Pool space charged for a local request. The firmware's private bookkeeping size is unknown.
const requestSize = 0x20;
const titleIdLength = 9;

export class sceNpService {
    private pool?: MemoryPartition;
    private rosterRequests?: Map<number, ServiceRequest>;
    private nextRosterId?: number;
    private lookupTransactions?: Map<number, ServiceRequest>;
    private nextLookupId?: number;
    private peakUsage?: number;

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x0F8F5821, 150, {disableInsideInterrupt: true})
    @I32 sceNpServiceInit(@I32 size: number, @I32 _stackSize: number, @I32 _priority: number) {
        if (this.pool) return ServiceError.AlreadyInitialized;
        if (size <= 0) return ServiceError.InvalidArgument;
        try {
            this.pool = this.context.memoryManager.userPartition.allocateLow(size, 'NP Service pool', 4);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return ServiceError.OutOfMemory;
            throw error;
        }
        return 0;
    }

    @nativeFunction(0x00ACFAC3, 150, {disableInsideInterrupt: true})
    @I32 sceNpServiceTerm() {
        if (!this.pool) return ServiceError.NotInitialized;
        this.pool.deallocate();
        this.pool = undefined;
        this.rosterRequests = undefined;
        this.lookupTransactions = undefined;
        this.peakUsage = undefined;
        return 0;
    }

    @nativeFunction(0x250488F9, 150, {disableInsideInterrupt: true})
    @I32 sceNpServiceGetMemoryStat(@U32 output: number) {
        if (!this.pool) return ServiceError.NotInitialized;
        const {memory} = this.context;
        if ((output & 3) || !memory.isValidRange(output, 12)) return ServiceError.InvalidArgument;
        memory.writeInt32(output, this.pool.size);
        memory.writeInt32(output + 4, this.peakUsage ?? 0);
        memory.writeInt32(output + 8, this.pool.getTotalFreeMemory());
        return 0;
    }

    @nativeFunction(0xBE22EEA3, 150)
    @I32 sceNpRosterCreateRequest() {
        const pool = this.pool;
        if (!pool) return RosterError.NotInitialized;
        const id = this.nextRosterId ?? 1;
        if (id > 0x7fffffff) return RosterError.IdNotAvailable;
        const request = this.allocateRequest(pool, 'NP roster request');
        if (!request) return RosterError.OutOfMemory;
        const requests = this.rosterRequests ??= new Map();
        requests.set(id, request);
        this.nextRosterId = id + 1;
        return id;
    }

    @nativeFunction(0x5F5E32AF, 150)
    @I32 sceNpRosterAbort(@I32 id: number) {
        const request = this.getRosterRequest(id);
        if (typeof request === 'number') return request;
        request.aborted = true;
        return 0;
    }

    @nativeFunction(0x66C64821, 150)
    @I32 sceNpRosterDeleteRequest(@I32 id: number) {
        const request = this.getRosterRequest(id);
        if (typeof request === 'number') return request;
        request.block.deallocate();
        this.rosterRequests!.delete(id);
        return 0;
    }

    @nativeFunction(0x58251346, 150)
    @I32 sceNpRosterGetFriendListEntryCount(@I32 id: number, @U32 options: number) {
        return this.checkRosterRequest(id, options) ?? RosterError.Offline;
    }

    @nativeFunction(0xA01443AA, 150)
    @I32 sceNpRosterGetBlockListEntryCount(@I32 id: number, @U32 options: number) {
        return this.checkRosterRequest(id, options) ?? RosterError.Offline;
    }

    @nativeFunction(0x4E851B10, 150)
    @I32 sceNpRosterGetFriendListEntry(@I32 id: number, @I32 count: number, @I32 start: number,
        @U32 total: number, @U32 retrieved: number, @U32 entries: number, @U32 options: number) {
        return this.readRoster(id, count, start, total, retrieved, entries, options);
    }

    @nativeFunction(0x506C318D, 150)
    @I32 sceNpRosterGetBlockListEntry(@I32 id: number, @I32 count: number, @I32 start: number,
        @U32 total: number, @U32 retrieved: number, @U32 entries: number, @U32 options: number) {
        return this.readRoster(id, count, start, total, retrieved, entries, options);
    }

    @nativeFunction(0x5494274B, 150)
    @I32 sceNpLookupCreateTransactionCtx(@U32 title: number) {
        const pool = this.pool;
        if (!pool) return LookupError.NotInitialized;
        const {memory} = this.context;
        if (!memory.isValidRange(title, titleIdLength)) return LookupError.InvalidArgument;
        const titleId = memory.getPointerStream(title, titleIdLength)!.readString(titleIdLength);
        if (!/^[A-Za-z0-9]{9}$/.test(titleId)) return LookupError.InvalidArgument;
        const id = this.nextLookupId ?? 1;
        if (id > 0x7fffffff) return LookupError.TooManyObjects;
        const request = this.allocateRequest(pool, `NP lookup transaction ${titleId}`);
        if (!request) return LookupError.OutOfMemory;
        const transactions = this.lookupTransactions ??= new Map();
        transactions.set(id, request);
        this.nextLookupId = id + 1;
        return id;
    }

    @nativeFunction(0x4B4E4E71, 150)
    @I32 sceNpLookupAbortTransaction(@I32 id: number) {
        const request = this.getLookupTransaction(id);
        if (typeof request === 'number') return request;
        request.aborted = true;
        return 0;
    }

    @nativeFunction(0xA670D3A3, 150)
    @I32 sceNpLookupDestroyTransactionCtx(@I32 id: number) {
        const request = this.getLookupTransaction(id);
        if (typeof request === 'number') return request;
        request.block.deallocate();
        this.lookupTransactions!.delete(id);
        return 0;
    }

    @nativeFunction(0xC76F55ED, 150)
    @I32 sceNpLookupTitleSmallStorage(@I32 id: number, @U32 data: number, @U32 size: number, @U32 length: number, @U32 options: number) {
        const error = this.checkLookupTransaction(id);
        if (error !== undefined) return error;
        const {memory} = this.context;
        if ((length & 3) || !memory.isValidRange(length, 4) || (size && !memory.isValidRange(data, size)) ||
            (options && !memory.isValidRange(options, 4))) return LookupError.InvalidArgument;
        return LookupError.NoLogin;
    }

    @nativeFunction(0x90E4DB6A, 150)
    @I32 sceNpLookupUserProfile(@I32 id: number, @U32 npId: number, @U32 profile: number) {
        const error = this.checkLookupTransaction(id);
        if (error !== undefined) return error;
        const {memory} = this.context;
        if (!memory.isValidRange(npId, 36) || !memory.isValidRange(profile, 1)) return LookupError.InvalidArgument;
        return LookupError.NoLogin;
    }

    private allocateRequest(pool: MemoryPartition, name: string): ServiceRequest | undefined {
        try {
            const block = pool.allocateLow(requestSize, name, 4);
            this.peakUsage = Math.max(this.peakUsage ?? 0, pool.size - pool.getTotalFreeMemory());
            return {block, aborted: false};
        } catch (error) {
            if (!(error instanceof OutOfMemoryError)) throw error;
        }
    }

    private getLookupTransaction(id: number) {
        if (!this.pool) return LookupError.NotInitialized;
        return this.lookupTransactions?.get(id) ?? LookupError.InvalidId;
    }

    private checkLookupTransaction(id: number) {
        const request = this.getLookupTransaction(id);
        if (typeof request === 'number') return request;
        if (request.aborted) return LookupError.Aborted;
    }

    private getRosterRequest(id: number) {
        if (!this.pool) return RosterError.NotInitialized;
        return this.rosterRequests?.get(id) ?? RosterError.IdNotAvailable;
    }

    private checkRosterRequest(id: number, options: number) {
        const request = this.getRosterRequest(id);
        if (typeof request === 'number') return request;
        if (request.aborted) return RosterError.Aborted;
        const {memory} = this.context;
        if (options && ((options & 3) || !memory.isValidRange(options, 4) || memory.lwu(options) !== 4)) {
            return RosterError.InvalidArgument;
        }
    }

    private readRoster(id: number, count: number, start: number, total: number, retrieved: number, entries: number, options: number) {
        const error = this.checkRosterRequest(id, options);
        if (error !== undefined) return error;
        const {memory} = this.context;
        if (count < 0 || start < 0 || ((total | retrieved) & 3) || !memory.isValidRange(total, 4) ||
            !memory.isValidRange(retrieved, 4) || (count > 0 && !memory.isValidRange(entries, 1))) {
            return RosterError.InvalidArgument;
        }
        // Only a signed-in roster service can supply account data.
        return RosterError.Offline;
    }
}
