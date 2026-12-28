import type {CpuState} from '../../core/cpu/cpu_core';
import {createSavedataCipher, cryptSavedataMember, finishSavedataMac, updateSavedataMac} from '../../core/kirk/savedata_crypto';
import {CPUSTATE, I32, nativeFunction, U32} from '../utils';

const illegalAddress = 0xFFFFFEFD;
const illegalSize = 0xFFFFFBFE;
const illegalAlignmentSize = 0xFFFFFBFF;
const randomError = 0xFFFFFEFB;
const macContextSize = 40;
const cipherContextSize = 24;
const blockSize = 16;
const chainOffset = 4;
const tailOffset = 20;
const tailSizeOffset = 36;
const counterOffset = 4;
const vectorOffset = 8;

export class sceChnnlsv {
    @nativeFunction(0xE7833020, 150)
    @I32 sceSdSetIndex(@U32 address: number, @I32 mode: number, @CPUSTATE state: CpuState) {
        if (!this.canAccess(state, address, macContextSize)) return illegalAddress;
        state.memory.writeInt32(address, mode);
        state.memory.memset(address + 4, 0, macContextSize - 4);
        return 0;
    }

    @nativeFunction(0x21BE78B4, 150)
    @I32 sceSdCleanList(@U32 address: number, @CPUSTATE state: CpuState) {
        if (!this.canAccess(state, address, cipherContextSize)) return illegalAddress;
        state.memory.memset(address, 0, cipherContextSize);
        return 0;
    }

    @nativeFunction(0xF21A1FCA, 150)
    @I32 sceSdRemoveValue(@U32 address: number, @U32 input: number, @U32 size: number, @CPUSTATE state: CpuState) {
        if (!this.canAccess(state, address, macContextSize) || (size && !this.canAccess(state, input, size))) return illegalAddress;
        const {memory} = state;
        const tailSize = memory.lwu(address + tailSizeOffset);
        if (tailSize > blockSize) return illegalSize;
        if (!size) return 0;
        const chain = memory.readBytes(address + chainOffset, blockSize).slice();
        const tail = memory.readBytes(address + tailOffset, blockSize).slice();
        const nextSize = updateSavedataMac(memory.lwu(address), chain, tail, tailSize, memory.getPointerU8Array(input, size));
        memory.writeUint8Array(address + chainOffset, chain);
        memory.writeUint8Array(address + tailOffset, tail);
        memory.sw(address + tailSizeOffset, nextSize);
        return 0;
    }

    @nativeFunction(0xC4C494F8, 150)
    @I32 sceSdGetLastIndex(@U32 address: number, @U32 output: number, @U32 key: number, @CPUSTATE state: CpuState) {
        if (!this.canAccess(state, address, macContextSize) || !this.canAccess(state, output, blockSize) ||
            (key && !this.canAccess(state, key, blockSize))) return illegalAddress;
        const {memory} = state;
        const tailSize = memory.lwu(address + tailSizeOffset);
        if (tailSize > blockSize) return illegalSize;
        const chain = memory.getPointerU8Array(address + chainOffset, blockSize);
        const tail = memory.getPointerU8Array(address + tailOffset, tailSize);
        const keyBytes = key ? memory.getPointerU8Array(key, blockSize) : undefined;
        const tag = finishSavedataMac(memory.lwu(address), chain, tail, keyBytes);
        memory.writeUint8Array(output, tag);
        memory.memset(address, 0, macContextSize);
        return 0;
    }

    @nativeFunction(0xABFDFC8B, 150)
    @I32 sceSdCreateList(@U32 address: number, @I32 mode: number, @I32 generation: number, @U32 header: number,
        @U32 key: number, @CPUSTATE state: CpuState) {
        if (!this.canAccess(state, address, cipherContextSize) || !this.canAccess(state, header, blockSize) ||
            (key && !this.canAccess(state, key, blockSize))) return illegalAddress;
        const {memory} = state;
        memory.sw(address, mode);
        memory.sw(address + counterOffset, 1);
        if (generation !== 1 && generation !== 2) return illegalAddress;
        const input = generation === 2 ? memory.getPointerU8Array(header, blockSize) : undefined;
        const keyBytes = key ? memory.getPointerU8Array(key, blockSize) : undefined;
        let cipher: ReturnType<typeof createSavedataCipher>;
        try {
            cipher = createSavedataCipher(mode, input, keyBytes);
        } catch {
            return randomError;
        }
        memory.writeUint8Array(address + vectorOffset, cipher.vector);
        if (generation === 1) memory.writeUint8Array(header, cipher.iv);
        return 0;
    }

    @nativeFunction(0x850A7FA1, 150)
    @I32 sceSdSetMember(@U32 address: number, @U32 data: number, @U32 size: number, @CPUSTATE state: CpuState) {
        if (!this.canAccess(state, address, cipherContextSize) || (size && !this.canAccess(state, data, size))) return illegalAddress;
        if (size % blockSize) return illegalAlignmentSize;
        if (!size) return 0;
        const {memory} = state;
        const vector = memory.readBytes(address + vectorOffset, blockSize);
        const bytes = memory.readBytes(data, size).slice();
        const counter = cryptSavedataMember(bytes, memory.lwu(address), vector, memory.lwu(address + counterOffset));
        memory.writeUint8Array(data, bytes);
        memory.sw(address + counterOffset, counter);
        return 0;
    }

    private canAccess(state: CpuState, address: number, size: number) {
        return state.memory.isValidRange(address, size) && (address < 0x80000000 || state.thread?.isKernelMode === true);
    }
}
