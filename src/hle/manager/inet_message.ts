import {Memory} from '../../core/memory';
import {Stream} from '../../global/stream';

const HEADER_SIZE = 28;
const IOVEC_SIZE = 8;
const IOVEC_LIMIT = 1024;
const EINVAL = 22;
const EFAULT = 14;

export interface InetMessage {
    name: number;
    nameLength: number;
    controlLength: number;
    vectors: Uint8Array[];
    size: number;
}

export function readInetMessage(memory: Memory, input: Stream | null): InetMessage | number {
    if (!input || input.available < HEADER_SIZE) return EFAULT;
    const header = input.slice();
    const name = header.readUInt32();
    const nameLength = header.readInt32();
    const iovecAddress = header.readUInt32();
    const iovecCount = header.readInt32();
    header.readUInt32(); // The ancillary-data pointer is only relevant when the length is nonzero.
    const controlLength = header.readInt32();
    if (iovecCount < 0 || iovecCount > IOVEC_LIMIT || nameLength < 0 || controlLength < 0) return EINVAL;
    const vectors: Uint8Array[] = [];
    let size = 0;
    if (iovecCount) {
        const iovec = memory.getPointerStream(iovecAddress);
        if (!iovec || iovec.available < iovecCount * IOVEC_SIZE) return EFAULT;
        for (let index = 0; index < iovecCount; index++) {
            const base = iovec.readUInt32();
            const length = iovec.readInt32();
            if (length < 0 || size + length > 0x7fffffff) return EINVAL;
            if (!length) continue;
            if (!memory.isValidAddress(base) || memory.availableAfterAddress(base) < length) return EFAULT;
            vectors.push(memory.getPointerU8Array(base, length));
            size += length;
        }
    }
    return {name, nameLength, controlLength, vectors, size};
}
