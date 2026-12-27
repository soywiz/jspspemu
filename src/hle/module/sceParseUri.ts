import {EmulatorContext} from "../../emu/context";
import {Stream} from "../../global/stream";
import {I32, nativeFunction, PTR, STRING, U32} from "../utils";

const invalidUri = 0x80433060;
const bufferTooSmall = 0x80433022;
const invalidParameter = 0x804331FE;
const parsedUriSize = 44;
const componentFlags = [1, 0x10, 0x20, 2, 8, 0x40, 0x80];
const defaultPorts: Readonly<Record<string, number>> = {http: 80, https: 443, ftp: 21, ssh: 22};

function parseUri(uri: string) {
    const scheme = /^[^/:]*:/.exec(uri)?.[0] ?? "";
    const name = scheme.slice(0, -1);
    let rest = uri.slice(scheme.length);
    const hasSlashes = name.length !== 0 && rest.startsWith("//");
    if (hasSlashes) rest = rest.slice(2);

    let port = /^https$/i.test(name) ? 443 : /^http$/i.test(name) ? 80 : 0;
    let user = "";
    let password = "";
    let host = "";
    if (hasSlashes || !rest.startsWith("/")) {
        const credentials = /^[^/@]*@/.exec(rest)?.[0];
        if (credentials) {
            const userInfo = credentials.slice(0, -1);
            const separator = userInfo.indexOf(":");
            user = separator < 0 ? userInfo : userInfo.slice(0, separator);
            password = separator < 0 ? "" : userInfo.slice(separator + 1);
            rest = rest.slice(credentials.length);
        }

        host = /^[A-Za-z0-9.-]*/.exec(rest)![0];
        rest = rest.slice(host.length);
        if (rest.startsWith(":")) {
            const end = rest.indexOf("/");
            const digits = rest.slice(1, end < 0 ? undefined : end);
            if (digits) {
                if (!/^[0-9]{1,5}$/.test(digits) || Number(digits) > 65536) return null;
                port = Number(digits) & 0xFFFF;
            }
            rest = end < 0 ? "" : rest.slice(end);
        }
    }

    const [, path, query = "", fragment = ""] = /^([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/.exec(rest)!;
    return {hasSlashes, port, parts: [name, user, password, host, path, query, fragment]};
}

export class sceParseUri {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x568518C9, 150)
    @I32 sceUriParse(@PTR parsed: Stream | null, @STRING uri: string | null, @U32 address: number,
        @PTR length: Stream | null, @I32 capacity: number) {
        if (uri === null) return invalidUri;
        const querySize = !parsed || !address;
        if (querySize && (!length || length.available < 4)) return invalidParameter;
        const result = parseUri(uri);
        if (!result) return invalidUri;
        const required = result.parts.reduce((size, part) => size + part.length + 1, 0);

        if (parsed && address) {
            if (capacity < required) return bufferTooSmall;
            const memory = this.context.memory;
            if (parsed.available < parsedUriSize || !memory.isValidAddress(address) ||
                memory.availableAfterAddress(address) < required) return -1;

            const work = memory.getPointerStream(address, required)!;
            parsed.writeInt32(Number(!result.hasSlashes));
            for (const part of result.parts) {
                parsed.writeUInt32(address + work.position);
                work.writeStringz(part);
            }
            parsed.writeUInt16(result.port);
            parsed.writeBytes(new Uint8Array(10));
        }
        if (length && length.available >= 4) length.writeInt32(required);
        return 0;
    }

    @nativeFunction(0x7EE318AF, 150)
    @I32 sceUriBuild(@PTR output: Stream | null, @PTR length: Stream | null, @I32 capacity: number,
        @PTR parsed: Stream | null, @U32 flags: number) {
        if (!parsed || parsed.available < parsedUriSize) return -1;
        const memory = this.context.memory;
        const hasSlashes = parsed.readUInt32() === 0;
        const parts = componentFlags.map((flag, index) => {
            const address = parsed.readUInt32();
            if (!(flags & flag) && (index !== 0 || !(flags & 4))) return "";
            return memory.isValidRange(address, 1) ? memory.getPointerStream(address)!.readStringz() : "";
        });
        const [scheme, user, password, host, path, query, fragment] = parts;
        const port = parsed.readUInt16();
        let uri = scheme.length > 0 && (flags & 1) !== 0 ? scheme + ":" : "";
        if (hasSlashes) uri += "//";
        if (user) uri += user + (password ? ":" + password : "") + "@";
        uri += host;
        if ((flags & 4) && port > 0 && port !== defaultPorts[scheme.toLowerCase()]) uri += ":" + port;
        uri += path + query + fragment;

        const required = uri.length + 1;
        if (length && length.available >= 4) length.writeInt32(required);
        if (!output) return 0;
        if (required > capacity || required > output.available) return -1;
        output.writeStringz(uri);
        return 0;
    }

    @nativeFunction(0x49E950EC, 150)
    @I32 sceUriEscape(@PTR output: Stream | null, @PTR length: Stream | null, @I32 capacity: number, @STRING source: string | null) {
        if (source === null) return invalidUri;
        const result = source.replace(/[^A-Za-z0-9_.*-]/g, character =>
            "%" + character.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase());
        return this.writeResult(output, length, capacity, result, 0);
    }

    @nativeFunction(0x062BB07E, 150)
    @I32 sceUriUnescape(@PTR output: Stream | null, @PTR length: Stream | null, @I32 capacity: number, @STRING source: string | null) {
        if (source === null || /%(?![\da-f]{2})/i.test(source)) return invalidUri;
        const result = source.replace(/%([\da-f]{2})/gi, (_, bytes) => String.fromCharCode(parseInt(bytes, 16)));
        // The firmware counts each escaped byte as five and each plain byte as one.
        return this.writeResult(output, length, capacity, result, 2 * source.length - result.length);
    }

    private writeResult(output: Stream | null, length: Stream | null, capacity: number, result: string, success: number) {
        const required = result.length + 1;
        if (output) {
            const written = Math.max(0, Math.min(capacity, required));
            if (output.available < written) return -1;
            if (written < required) {
                output.writeString(result.slice(0, written));
                return bufferTooSmall;
            }
            output.writeStringz(result);
        }
        if (length && length.available >= 4) length.writeInt32(required);
        return success;
    }
}
