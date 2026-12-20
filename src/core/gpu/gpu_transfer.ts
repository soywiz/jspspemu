import {Memory} from '../memory';
import {GpuOpCodes as Op} from './gpu_opcodes';

function transferUsesVram(strideAndAddress: number) {
    const upperAddress = (strideAndAddress << 8) & 0x0F000000;
    return upperAddress === Memory.DEFAULT_FRAME_ADDRESS;
}

export function geTransferUsesVram(data: Uint32Array) {
    return transferUsesVram(data[Op.TRXSBW]) || transferUsesVram(data[Op.TRXDBW]);
}

function transferRegion(address: number, strideAndAddress: number, position: number, pixelSize: number) {
    const base = (address & 0xFFFFF0) | ((strideAndAddress << 8) & 0x0F000000);
    const stride = strideAndAddress & 0x7F8;
    const rowBytes = stride > 0x400 ? 0 : stride * pixelSize;
    const x = (position & 0x3FF) * pixelSize;
    const y = (position >> 10) & 0x3FF;
    const vram = transferUsesVram(strideAndAddress);
    return {start: base + y * rowBytes + x, rowBytes, vram};
}

function transferSize(data: Uint32Array, command: number) {
    const pixelSize = (command & 1) ? 4 : 2;
    const size = data[Op.TRXSIZE];
    return {pixelSize, widthBytes: ((size & 0x3FF) + 1) * pixelSize, height: ((size >> 10) & 0x3FF) + 1};
}

export function geVramUploadRange(data: Uint32Array, command: number) {
    if (transferUsesVram(data[Op.TRXSBW]) || !transferUsesVram(data[Op.TRXDBW])) return;
    const {pixelSize, widthBytes, height} = transferSize(data, command);
    const {start, rowBytes} = transferRegion(data[Op.TRXDBP], data[Op.TRXDBW], data[Op.TRXDPOS], pixelSize);
    const size = (height - 1) * rowBytes + widthBytes;
    // Mirrored or wrapping uploads still use the full GE barrier.
    if (start + size <= Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE) return {start, size};
}

function validRange(memory: Memory, start: number, bytes: number) {
    return memory.isValidAddress(start) && memory.isValidAddress(start + bytes - 1) &&
        memory.availableAfterAddress(start) >= bytes;
}

function copyTransferRow(memory: Memory, source: number, destination: number, length: number,
                         sourceVram: boolean, destinationVram: boolean) {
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
            const address = group + offset;
            const block = sourceVram ? memory.mapVramAddress(address) : address;
            const slot = (block >> 4) & 3;
            const bytes = blocks[slot] === block && masks[slot]
                ? slots.subarray(slot * slotSize, (slot + 1) * slotSize)
                : memory.getPointerU8Array(block, slotSize);
            loaded.set(bytes, offset);
        }
        for (let offset = 0; offset < groupLength; offset++) {
            const address = group + offset;
            const target = destination + address - source;
            const blockStart = target & ~15;
            const block = destinationVram ? memory.mapVramAddress(blockStart) : blockStart;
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

function rowAddress(region: ReturnType<typeof transferRegion>, row: number) {
    const address = region.start + row * region.rowBytes;
    // The GE wraps its VRAM window, including rows that start beyond its end.
    return region.vram ? Memory.DEFAULT_FRAME_ADDRESS + (address & (Memory.VRAM_WINDOW_SIZE - 1)) : address;
}

function contiguousAddress(memory: Memory, address: number, bytes: number, vram: boolean) {
    if (vram) return memory.vramContiguousBytes(address, bytes) === bytes ? memory.mapVramAddress(address) : -1;
    return validRange(memory, address, bytes) ? address : -1;
}

export interface VramTransfer {
    src: number; srcPitch: number; dst: number; dstPitch: number; widthBytes: number; height: number;
}

export interface TransferRenderer {
    copyVram?(transfer: VramTransfer): boolean;
}

export function copyGeTransfer(memory: Memory, data: Uint32Array, command: number, renderer?: TransferRenderer) {
    const {pixelSize, widthBytes, height} = transferSize(data, command);
    const source = transferRegion(data[Op.TRXSBP], data[Op.TRXSBW], data[Op.TRXSPOS], pixelSize);
    const destination = transferRegion(data[Op.TRXDBP], data[Op.TRXDBW], data[Op.TRXDPOS], pixelSize);
    const bytes = widthBytes * height;

    if (renderer?.copyVram && source.vram && destination.vram && pixelSize === 4) {
        const {start: src, rowBytes: srcPitch} = source, {start: dst, rowBytes: dstPitch} = destination;
        const srcEnd = src + (height - 1) * srcPitch + widthBytes, dstEnd = dst + (height - 1) * dstPitch + widthBytes;
        // Only independent rectangles in the linear eDRAM window can share
        // a snapshot. Wrapped and overlapping copies retain GE block order.
        if (widthBytes <= srcPitch && widthBytes <= dstPitch && (srcEnd <= dst || dstEnd <= src) &&
            Math.max(srcEnd, dstEnd) <= Memory.DEFAULT_FRAME_ADDRESS + Memory.EDRAM_SIZE &&
            renderer.copyVram({src, srcPitch, dst, dstPitch, widthBytes, height})) {
            for (let row = dst; row < dstEnd; row += dstPitch) {
                memory.markVramWrite(row, widthBytes);
                memory.invalidateDataRange.dispatch(row, row + widthBytes);
            }
            return bytes;
        }
    }

    if (source.rowBytes === widthBytes && destination.rowBytes === widthBytes) {
        const src = contiguousAddress(memory, rowAddress(source, 0), bytes, source.vram);
        const dst = contiguousAddress(memory, rowAddress(destination, 0), bytes, destination.vram);
        if (src >= 0 && dst >= 0 && Math.abs(src - dst) >= bytes) {
            if (destination.vram) memory.copyToVram(src, dst, bytes);
            else memory.copy(src, dst, bytes);
            memory.invalidateDataRange.dispatch(dst, dst + bytes);
            return bytes;
        }
    }

    for (let y = 0; y < height; y++) {
        const src = rowAddress(source, y);
        const dst = rowAddress(destination, y);
        if (src === dst) continue;
        const physicalSrc = contiguousAddress(memory, src, widthBytes, source.vram);
        const physicalDst = contiguousAddress(memory, dst, widthBytes, destination.vram);
        if ((!source.vram && physicalSrc < 0) || (!destination.vram && physicalDst < 0)) continue;
        if (physicalSrc >= 0 && physicalDst >= 0) {
            if (physicalSrc === physicalDst) continue;
            if (Math.abs(physicalSrc - physicalDst) < widthBytes) {
                copyTransferRow(memory, physicalSrc, physicalDst, widthBytes, false, false);
            } else if (destination.vram) {
                memory.copyToVram(physicalSrc, physicalDst, widthBytes);
            } else {
                memory.copy(physicalSrc, physicalDst, widthBytes);
            }
            memory.invalidateDataRange.dispatch(physicalDst, physicalDst + widthBytes);
        } else {
            copyTransferRow(memory, src, dst, widthBytes, source.vram, destination.vram);
            memory.invalidateDataRange.dispatch(dst, dst + widthBytes);
        }
    }
    return bytes;
}
