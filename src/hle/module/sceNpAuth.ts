import {Stream} from "../../global/stream";
import {I32, nativeFunction, PTR} from "../utils";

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

export class sceNp {
    @nativeFunction(0x857B47D3, 150)
    @I32 sceNpInit() { return 0; }

    @nativeFunction(0x37E1E274, 150)
    @I32 sceNpTerm() { return 0; }
}

export class sceNpAuth {
    @nativeFunction(0xA1DE86F8, 150)
    @I32 sceNpAuthInit(@I32 _poolSize: number, @I32 _stackSize: number, @I32 _priority: number) { return 0; }

    @nativeFunction(0x4EC1F667, 150)
    @I32 sceNpAuthTerm() { return 0; }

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
