import {Stream} from '../../global/stream';
import {sha1Hash} from '../manager/hash';
import {I32, nativeFunction, PTR, U32} from '../utils';

export class sceSha1 {
    @nativeFunction(0xB94ACDAE, 150)
    @I32 sceSha1Digest(@PTR input: Stream | null, @U32 size: number, @PTR output: Stream | null) {
        if (!input || input === Stream.INVALID) return -1;
        return sha1Hash.digest(input, size, output) === 0 ? 0 : -1;
    }
}
