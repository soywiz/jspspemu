import type {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {OutOfMemoryError, type MemoryPartition} from "../manager/memory";
import {I32, nativeFunction, PTR, U32} from "../utils";

const poolHeaderSize = 0x20;

const enum AuthError {
    AlreadyInitialized = 0x80550301,
    NotInitialized = 0x80550302,
    OutOfMemory = 0x80550304,
    InvalidArgument = 0x80550311,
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

export class sceNpAuth {
    private pool?: MemoryPartition;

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
        memory.writeInt32(output + 4, 0); // No requests occupy the idle pool.
        memory.writeInt32(output + 8, capacity);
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
