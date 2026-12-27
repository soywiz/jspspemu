import {Stream} from '../../global/stream';
import {md5Hash} from '../manager/hash';
import {I32, nativeFunction, PTR, U32} from '../utils';

export class sceMd5 {
    @nativeFunction(0x19884A15, 150)
    @I32 sceMd5BlockInit(@PTR context: Stream | null) {
        return md5Hash.init(context) === 0 ? 0 : -1;
    }

    @nativeFunction(0xA30206C2, 150)
    @I32 sceMd5BlockUpdate(@PTR context: Stream | null, @PTR input: Stream | null, @U32 size: number) {
        return md5Hash.update(context, input, size) === 0 ? 0 : -1;
    }

    @nativeFunction(0x4876AFFF, 150)
    @I32 sceMd5BlockResult(@PTR context: Stream | null, @PTR output: Stream | null) {
        return md5Hash.result(context, output) === 0 ? 0 : -1;
    }

    @nativeFunction(0x98E31A9E, 150)
    @I32 sceMd5Digest(@PTR input: Stream | null, @U32 size: number, @PTR output: Stream | null) {
        if (!input || input === Stream.INVALID) return -1;
        return md5Hash.digest(input, size, output) === 0 ? 0 : -1;
    }
}
