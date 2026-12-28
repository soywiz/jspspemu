import {sha256} from '@noble/hashes/sha2.js';
import type {EmulatorContext} from '../../emu/context';
import {I32, nativeFunction, U32} from '../utils';

export class sceSha256 {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x318A350C, 370)
    @I32 sceSha256Digest(@U32 input: number, @I32 length: number, @U32 output: number) {
        const {memory} = this.context;
        if (!memory.isValidRange(input, length) || !memory.isValidRange(output, sha256.outputLen)) return -1;
        const digest = sha256(memory.readBytes(input, length));
        memory.writeUint8Array(output, digest);
        return 0;
    }
}
