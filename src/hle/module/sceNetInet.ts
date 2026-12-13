import type {EmulatorContext} from "../../emu/context";
import type {Stream} from "../../global/stream";
import {SceKernelErrors} from "../SceKernelErrors";
import type {Thread} from "../manager/thread";
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from "../utils";

const AF_INET = 2;
const EBADF = 9;
const EMFILE = 24;
const ENOSPC = 28;
const EAFNOSUPPORT = 106;
const EPROTONOSUPPORT = 123;
const SOCKET_LIMIT = 255;
const SOCKET_PROTOCOLS = new Map<number, number>([[1, 6], [2, 17], [3, 0], [6, 17], [10, 6]]);

export class sceNetInet {
    private initialized = false;
    private errno = new WeakMap<Thread, number>();
    private readonly sockets = new Set<number>();

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x17943399, 150)
    @I32 sceNetInetInit() {
        if (this.initialized) return SceKernelErrors.ERROR_NET_INET_ALREADY_INITIALIZED;
        this.initialized = true;
        this.errno = new WeakMap();
        return 0;
    }

    @nativeFunction(0xA9ED66B9, 150)
    @I32 sceNetInetTerm() {
        this.initialized = false;
        this.errno = new WeakMap();
        this.sockets.clear();
        return 0;
    }

    private hasNetworkStackSpace(thread: Thread) {
        return (thread.state.SP >>> 0) - thread.stackPartition.low >= 0xff0;
    }

    private fail(thread: Thread, errno: number) {
        this.errno.set(thread, errno);
        return -1;
    }

    @nativeFunction(0x8B7B220F, 150)
    @I32 sceNetInetSocket(@I32 family: number, @I32 type: number, @I32 protocol: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        if (!this.initialized) return this.fail(thread, SceKernelErrors.ERROR_NET_NO_SPACE);
        const supported = SOCKET_PROTOCOLS.get(type);
        if (family !== AF_INET || supported === undefined || (protocol !== 0 && protocol !== supported)) {
            return this.fail(thread, EPROTONOSUPPORT);
        }
        if (this.sockets.size >= SOCKET_LIMIT) return this.fail(thread, EMFILE);
        let socket = 1;
        while (this.sockets.has(socket)) socket++;
        this.sockets.add(socket);
        this.errno.set(thread, 0);
        return socket;
    }

    @nativeFunction(0x8D7284EA, 150)
    @I32 sceNetInetClose(@I32 socket: number, @THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return -1;
        if (!this.sockets.delete(socket)) return this.fail(thread, EBADF);
        this.errno.set(thread, 0);
        return 0;
    }

    @nativeFunction(0xFBABE411, 150)
    @I32 sceNetInetGetErrno(@THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return SceKernelErrors.ERROR_NET_INSUFFICIENT_STACK;
        return this.errno.get(thread) ?? SceKernelErrors.ERROR_NET_NO_SPACE;
    }

    @nativeFunction(0x8CA3A97E, 150)
    @U32 sceNetInetGetPspError(@THREAD thread: Thread) {
        if (!this.hasNetworkStackSpace(thread)) return SceKernelErrors.ERROR_NET_INSUFFICIENT_STACK;
        const errno = this.sceNetInetGetErrno(thread);
        return errno === 0 ? 0 : 0x80010000 | (errno & 0xffff);
    }

    @nativeFunction(0xB75D5B0A, 150)
    @U32 sceNetInetInetAddr(@STRING input: string | null, @THREAD thread: Thread) {
        thread.manager.clock.advanceMicroseconds(3);
        return parseIPv4(input, false) ?? 0xffffffff;
    }

    @nativeFunction(0x1BDF5D13, 150)
    @I32 sceNetInetInetAton(@STRING input: string | null, @PTR output: Stream | null, @THREAD thread: Thread) {
        thread.manager.clock.advanceMicroseconds(3);
        return writeIPv4(input, output, false);
    }

    @nativeFunction(0xE30B8C19, 150)
    @I32 sceNetInetInetPton(@I32 family: number, @STRING input: string | null, @PTR output: Stream | null,
                          @THREAD thread: Thread) {
        thread.manager.clock.advanceMicroseconds(3);
        if (family !== AF_INET) {
            this.errno.set(thread, EAFNOSUPPORT);
            return -1;
        }
        return writeIPv4(input, output, true);
    }

    @nativeFunction(0xD0792666, 150)
    @U32 sceNetInetInetNtop(@I32 family: number, @PTR input: Stream | null, @U32 output: number, @U32 size: number,
                          @THREAD thread: Thread) {
        thread.manager.clock.advanceMicroseconds(3);
        if (family !== AF_INET) {
            this.errno.set(thread, EAFNOSUPPORT);
            return 0;
        }
        if (!input || input.available < 4) return 0;
        const address = input.readBytes(4).join('.');
        const length = address.length + 1;
        if (size < length) {
            this.errno.set(thread, ENOSPC);
            return 0;
        }
        const memory = this.context.memory;
        if (!output || !memory.isValidAddress(output) || memory.availableAfterAddress(output) < length) return 0;
        memory.getPointerStream(output, length)!.writeStringz(address);
        return output;
    }
}

function parseIPv4(input: string | null, decimalOnly: boolean) {
    if (!input) return undefined;
    // Both PSP parsers stop at ASCII whitespace. The legacy form lets the last part fill the remaining bytes.
    const parts = input.split(/[ \t\r\n\v\f]/, 1)[0].split('.');
    if (parts.length > 4 || (decimalOnly && parts.length !== 4)) return undefined;
    let address = 0;
    for (let index = 0; index < parts.length; index++) {
        const part = parts[index];
        let value: number;
        if (/^(?:0|[1-9][0-9]*)$/.test(part)) value = Number(part);
        else if (!decimalOnly && /^0[0-7]+$/.test(part)) value = parseInt(part, 8);
        else if (!decimalOnly && /^0x[0-9a-f]*$/i.test(part)) value = parseInt(part.slice(2) || '0', 16);
        else return undefined;

        const byteCount = index === parts.length - 1 ? 4 - index : 1;
        const limit = 256 ** byteCount;
        if (value >= limit) return undefined;
        address = address * limit + value;
    }
    return ((address >>> 24) | ((address >>> 8) & 0xff00) | ((address & 0xff00) << 8) | (address << 24)) >>> 0;
}

function writeIPv4(input: string | null, output: Stream | null, decimalOnly: boolean) {
    if (!output || output.available < 4) return 0;
    const address = parseIPv4(input, decimalOnly);
    if (address === undefined) return 0;
    output.writeUInt32(address);
    return 1;
}
