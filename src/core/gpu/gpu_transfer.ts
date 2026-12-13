import {Memory} from '../memory';
import {GpuOpCodes as Op} from './gpu_opcodes';

function transferRegion(address: number, strideAndAddress: number, position: number, pixelSize: number) {
    const base = (address & 0xFFFFF0) | ((strideAndAddress << 8) & 0x0F000000);
    const stride = strideAndAddress & 0x7F8;
    const rowBytes = stride > 0x400 ? 0 : stride * pixelSize;
    const x = (position & 0x3FF) * pixelSize;
    const y = (position >> 10) & 0x3FF;
    return {start: base + y * rowBytes + x, rowBytes};
}

function validRange(memory: Memory, start: number, bytes: number) {
    return memory.isValidAddress(start) && memory.isValidAddress(start + bytes - 1) &&
        memory.availableAfterAddress(start) >= bytes;
}

function copyOverlappingRow(memory: Memory, source: number, destination: number, length: number) {
    // The GE reads four 16-byte blocks at a time. Writes to live blocks can feed a later read.
    const slotSize = 16;
    const slots = new Uint8Array(64);
    const loaded = new Uint8Array(64);
    const blocks = new Int32Array(4).fill(-1);
    const masks = new Uint16Array(4);
    const flush = (slot: number) => {
        const address = blocks[slot];
        const mask = masks[slot];
        for (let byte = 0; byte < slotSize; byte++) {
            if (mask & (1 << byte)) memory.sb(address + byte, slots[slot * slotSize + byte]);
        }
    };

    const end = source + length;
    const endBlock = (end + 15) & ~15;
    for (let group = source & ~15; group < endBlock; group += loaded.length) {
        const groupLength = Math.min(loaded.length, endBlock - group);
        for (let offset = 0; offset < groupLength; offset += slotSize) {
            const block = group + offset;
            const slot = (block >> 4) & 3;
            const bytes = blocks[slot] === block && masks[slot]
                ? slots.subarray(slot * slotSize, (slot + 1) * slotSize)
                : memory.getPointerU8Array(block, slotSize);
            loaded.set(bytes, offset);
        }
        for (let offset = 0; offset < groupLength; offset++) {
            const address = group + offset;
            const target = destination + address - source;
            const block = target & ~15;
            const slot = (block >> 4) & 3;
            const byte = target & 15;
            if (block !== blocks[slot]) {
                flush(slot);
                blocks[slot] = block;
                masks[slot] = 0;
            }
            slots[slot * slotSize + byte] = loaded[offset];
            if (address >= source && address < end) masks[slot] |= 1 << byte;
        }
    }
    for (let slot = 0; slot < blocks.length; slot++) flush(slot);
}

export function copyGeTransfer(memory: Memory, data: Uint32Array, command: number) {
    const pixelSize = (command & 1) ? 4 : 2;
    const size = data[Op.TRXSIZE];
    const widthBytes = ((size & 0x3FF) + 1) * pixelSize;
    const height = ((size >> 10) & 0x3FF) + 1;
    const source = transferRegion(data[Op.TRXSBP], data[Op.TRXSBW], data[Op.TRXSPOS], pixelSize);
    const destination = transferRegion(data[Op.TRXDBP], data[Op.TRXDBW], data[Op.TRXDPOS], pixelSize);
    const bytes = widthBytes * height;

    if (source.rowBytes === widthBytes && destination.rowBytes === widthBytes &&
        Math.abs(source.start - destination.start) >= bytes &&
        validRange(memory, source.start, bytes) && validRange(memory, destination.start, bytes)) {
        memory.copy(source.start, destination.start, bytes);
        memory.invalidateDataRange.dispatch(destination.start, destination.start + bytes);
        return;
    }

    for (let y = 0; y < height; y++) {
        const src = source.start + y * source.rowBytes;
        const dst = destination.start + y * destination.rowBytes;
        if (src === dst) continue;
        if (!validRange(memory, src, widthBytes) || !validRange(memory, dst, widthBytes)) continue;
        if (Math.abs(src - dst) < widthBytes) {
            copyOverlappingRow(memory, src, dst, widthBytes);
        } else {
            memory.copy(src, dst, widthBytes);
        }
        memory.invalidateDataRange.dispatch(dst, dst + widthBytes);
    }
}
