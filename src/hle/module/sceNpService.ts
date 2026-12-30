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

interface RosterRequest {
    block: MemoryPartition;
    aborted: boolean;
}

// Pool space charged for a local roster request. The firmware's private bookkeeping size is unknown.
const rosterRequestSize = 0x20;

export class sceNpService {
    private pool?: MemoryPartition;
    private rosterRequests?: Map<number, RosterRequest>;
    private nextRosterId?: number;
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
        let block;
        try {
            block = pool.allocateLow(rosterRequestSize, 'NP roster request', 4);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return RosterError.OutOfMemory;
            throw error;
        }
        const requests = this.rosterRequests ??= new Map();
        requests.set(id, {block, aborted: false});
        this.nextRosterId = id + 1;
        this.peakUsage = Math.max(this.peakUsage ?? 0, pool.size - pool.getTotalFreeMemory());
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
