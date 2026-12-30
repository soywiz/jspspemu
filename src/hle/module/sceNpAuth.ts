import type {CpuState} from "../../core/cpu/cpu_core";
import type {EmulatorContext} from "../../emu/context";
import {registerStateCallback} from "../../global/state_callback";
import {Stream} from "../../global/stream";
import {OutOfMemoryError, type MemoryPartition} from "../manager/memory";
import type {Thread} from "../manager/thread";
import {CPUSTATE, I32, nativeFunction, PTR, U32} from "../utils";

const poolHeaderSize = 0x20;
const requestMinSize = 32;
const requestWithArgumentSize = 36;
// Space charged for the local request. The firmware's bookkeeping is private.
const requestAllocationSize = 0x40;
const requestDelay = 1000;

const enum AuthError {
    AlreadyInitialized = 0x80550301,
    NotInitialized = 0x80550302,
    OutOfMemory = 0x80550304,
    RequestNotFound = 0x80550305,
    Busy = 0x80550306,
    Aborted = 0x80550307,
    InvalidServiceId = 0x80550308,
    InvalidEntitlementId = 0x8055030A,
    InvalidDataLength = 0x8055030B,
    UnsupportedVersion = 0x8055030C,
    InvalidArgument = 0x80550311,
    ServiceDown = 0x80550401,
}

const enum TicketValue {
    Null = 0,
    Int = 1,
    Long = 2,
    String = 4,
    Date = 7,
    Ascii = 8,
    Region = 0x3011,
}

const enum TicketError {
    MissingParameter = 0x8055030F,
    Version = 0x80550310,
    InvalidArgument = 0x80550503,
    Size = 0x80550505,
    Malformed = 0x80550603,
}

const parameterTypes = [TicketValue.Ascii, TicketValue.Int, TicketValue.Date, TicketValue.Date, TicketValue.Long,
    TicketValue.String, TicketValue.Ascii, TicketValue.String, TicketValue.Ascii, TicketValue.Int, TicketValue.Date];
const emptyParameter = new Uint8Array(256);

interface AuthRequest {
    block: MemoryPartition;
    callback: number;
    argument: number;
    gp: number;
    result?: AuthError;
    cancelWake?: () => void;
}

export class sceNpAuth {
    private static readonly queueCompletion = registerStateCallback('npAuth.queueCompletion', (
        {module, id}: {module: sceNpAuth; id: number},
    ) => module.queueCompletion(id));
    private static readonly deliverCompletion = registerStateCallback('npAuth.deliverCompletion', (
        {module, id}: {module: sceNpAuth; id: number}, thread: Thread,
    ) => module.deliverCompletion(id, thread));

    private pool?: MemoryPartition;
    private requests?: Map<number, AuthRequest>;
    private nextRequestId?: number;
    private peakUsage?: number;

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xA1DE86F8, 150)
    @I32 sceNpAuthInit(@U32 size: number, @U32 _stackSize: number, @U32 _priority: number) {
        if (this.pool) return AuthError.AlreadyInitialized;
        if (size <= poolHeaderSize) return AuthError.InvalidArgument;
        try {
            this.pool = this.context.memoryManager.userPartition.allocateLow(size, 'NP Auth pool', poolHeaderSize);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return AuthError.OutOfMemory;
            throw error;
        }
        return 0;
    }

    @nativeFunction(0x4EC1F667, 150)
    @I32 sceNpAuthTerm() {
        if (!this.pool) return AuthError.NotInitialized;
        for (const request of this.requests?.values() ?? []) request.cancelWake?.();
        this.requests = undefined;
        this.peakUsage = undefined;
        this.pool.deallocate();
        this.pool = undefined;
        return 0;
    }

    @nativeFunction(0xF4531ADC, 150)
    @I32 sceNpAuthGetMemoryStat(@U32 output: number) {
        if (!this.pool) return AuthError.NotInitialized;
        const {memory} = this.context;
        if ((output & 3) !== 0 || !memory.isValidRange(output, 12)) return AuthError.InvalidArgument;
        const capacity = this.pool.size - poolHeaderSize;
        memory.writeInt32(output, capacity);
        memory.writeInt32(output + 4, this.peakUsage ?? 0);
        memory.writeInt32(output + 8, this.pool.getTotalFreeMemory() - poolHeaderSize);
        return 0;
    }

    @nativeFunction(0xCD86A656, 150)
    @I32 sceNpAuthCreateStartRequest(@U32 params: number, @CPUSTATE state: CpuState) {
        const pool = this.pool;
        if (!pool) return AuthError.NotInitialized;
        const {memory, threadManager} = this.context;
        if ((params & 3) || !memory.isValidRange(params, 4)) return AuthError.InvalidArgument;
        const size = memory.lwu(params);
        if (size < requestMinSize || (size & 3) || !memory.isValidRange(params, size)) return AuthError.InvalidArgument;

        const major = memory.lhu(params + 4), minor = memory.lhu(params + 6);
        if (!((major === 2 && minor === 1) || (major === 3 && minor === 0))) return AuthError.UnsupportedVersion;
        if (!this.isRequestString(memory.lwu(params + 8))) return AuthError.InvalidServiceId;
        const cookieSize = memory.lwu(params + 16);
        if (cookieSize && !memory.isValidRange(memory.lwu(params + 12), cookieSize)) return AuthError.InvalidDataLength;
        const entitlement = memory.lwu(params + 20);
        if (entitlement && !this.isRequestString(entitlement)) return AuthError.InvalidEntitlementId;
        const callback = memory.lwu(params + 28);
        if (callback && ((callback & 3) || !memory.isValidRange(callback, 4))) return AuthError.InvalidArgument;
        const argument = size >= requestWithArgumentSize ? memory.lwu(params + 32) : 0;
        const id = this.nextRequestId ?? 1;
        if (id > 0x7FFFFFFF) return AuthError.OutOfMemory;

        const address = pool.low + poolHeaderSize;
        const slot = pool.childPartitions.find(part => !part.allocated && part.high - Math.max(address, part.low) >= requestAllocationSize);
        if (!slot) return AuthError.OutOfMemory;
        const block = pool.allocateSet(requestAllocationSize, Math.max(address, slot.low), 'NP Auth request');
        const request: AuthRequest = {block, callback, argument, gp: state.GP};
        const requests = this.requests ??= new Map();
        requests.set(id, request);
        this.nextRequestId = id + 1;
        this.peakUsage = Math.max(this.peakUsage ?? 0, pool.size - pool.getTotalFreeMemory());
        request.cancelWake = threadManager.clock.schedule(requestDelay, sceNpAuth.queueCompletion({module: this, id}));
        return id;
    }

    @nativeFunction(0x3F1C1F70, 150)
    @I32 sceNpAuthGetTicket(@I32 id: number, @U32 output: number, @I32 length: number) {
        const request = this.getRequest(id);
        if (typeof request === 'number') return request;
        if (length <= 0 || !this.context.memory.isValidRange(output, length)) return AuthError.InvalidArgument;
        return request.result ?? AuthError.Busy;
    }

    @nativeFunction(0xD99455DD, 150)
    @I32 sceNpAuthAbortRequest(@I32 id: number) {
        const request = this.getRequest(id);
        if (typeof request === 'number') return request;
        if (request.result === undefined) {
            request.result = AuthError.Aborted;
            request.cancelWake?.();
            request.cancelWake = undefined;
        }
        return 0;
    }

    @nativeFunction(0x72BB0467, 150)
    @I32 sceNpAuthDestroyRequest(@I32 id: number) {
        const request = this.getRequest(id);
        if (typeof request === 'number') return request;
        this.requests!.delete(id);
        request.cancelWake?.();
        request.block.deallocate();
        return 0;
    }

    @nativeFunction(0x5A3CB57A, 150)
    @I32 sceNpAuthGetTicketParam(@PTR ticket: Stream | null, @I32 length: number, @I32 index: number, @PTR output: Stream | null) {
        if (!output || output.available < emptyParameter.length) return TicketError.InvalidArgument;
        output.slice().writeBytes(emptyParameter);
        if (length < 4 || length > 0x10000) return TicketError.Size;
        if (!ticket || length > ticket.available || index < 0 || index > parameterTypes.length) return TicketError.InvalidArgument;

        const input = ticket.sliceWithLength(0, length);
        const version = input.readUInt32BE();
        const major = version >>> 28, minor = (version >>> 16) & 0xff;
        if (!((major === 2 && minor === 1) || (major === 3 && minor === 0))) return TicketError.Version;
        if (index === parameterTypes.length) return TicketError.MissingParameter;
        if (length < 12 || input.sliceFrom(8).readUInt16BE() !== 0x3000) return TicketError.Malformed;

        input.position = 12;
        // The PSP writes each value it visits, even if the requested parameter fails validation.
        for (let parameter = 0; parameter <= index; parameter++) {
            if (input.available < 4) return TicketError.Malformed;
            const type = input.readUInt16BE();
            const valueLength = input.readUInt16BE();
            if (valueLength > input.available) return TicketError.Malformed;
            this.writeParameter(input.slice(), output.slice(), type, valueLength);
            if (type !== parameterTypes[parameter]) return TicketError.Malformed;
            input.position += valueLength;
        }
        return 0;
    }

    private isRequestString(address: number) {
        const {memory} = this.context;
        if (!memory.isValidRange(address, 1)) return false;
        const length = Math.min(256, memory.availableAfterAddress(address));
        return memory.getPointerU8Array(address, length).indexOf(0) > 0;
    }

    private getRequest(id: number) {
        if (!this.pool) return AuthError.NotInitialized;
        return this.requests?.get(id) ?? AuthError.RequestNotFound;
    }

    private queueCompletion(id: number) {
        const request = this.requests?.get(id);
        if (!request || request.result !== undefined) return;
        request.cancelWake = undefined;
        if (request.callback) this.context.callbackManager.deferAction(sceNpAuth.deliverCompletion({module: this, id}));
        else request.result = AuthError.ServiceDown;
    }

    private deliverCompletion(id: number, thread: Thread) {
        const request = this.requests?.get(id);
        if (!request || request.result !== undefined) return;
        request.result = AuthError.ServiceDown;
        this.context.interop.execute(thread.state, request.callback, [id, request.result, request.argument], request.gp);
    }

    private writeParameter(value: Stream, output: Stream, type: TicketValue, length: number) {
        if (type === TicketValue.Null) return;
        output.slice().writeBytes(emptyParameter);
        switch (type) {
            case TicketValue.Int:
                if (value.available >= 4) output.writeUInt32(value.readUInt32BE());
                break;
            case TicketValue.Long:
            case TicketValue.Date:
                if (value.available >= 8) {
                    const high = value.readUInt32BE();
                    output.writeUInt32(value.readUInt32BE()).writeUInt32(high);
                }
                break;
            case TicketValue.String:
            case TicketValue.Ascii:
                output.writeBytes(value.readBytes(Math.min(length, emptyParameter.length - 1)));
                break;
            case TicketValue.Region:
                if (value.available >= 4) output.writeUInt16(value.readUInt16BE()).writeBytes(value.readBytes(2));
                break;
        }
    }
}
