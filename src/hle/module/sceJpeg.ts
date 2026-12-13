import type {EmulatorContext} from '../../emu/context';
import {AcceptCallbacks} from '../../global/utils';
import {SceKernelErrors} from '../SceKernelErrors';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, THREAD} from '../utils';

export class sceJpeg {
    private initialized = false;
    private decoderCreated = false;

    constructor(context: EmulatorContext) {
        context.jpeg = this;
    }

    reset() {
        this.initialized = false;
        this.decoderCreated = false;
    }

    @nativeFunction(0xAC9E70E6, 271)
    @I32 sceJpegInitMJpeg(@THREAD thread: Thread) {
        if (this.initialized) return SceKernelErrors.ERROR_JPEG_ALREADY_INIT;
        this.initialized = true;
        return this.delay(thread, 130);
    }

    @nativeFunction(0x9D47469C, 271)
    @I32 sceJpegCreateMJpeg(@I32 width: number, @I32 _height: number) {
        if (!this.initialized || this.decoderCreated) return SceKernelErrors.ERROR_JPEG_INVALID_STATE;
        if (width > 1024) return SceKernelErrors.ERROR_JPEG_INVALID_SIZE;
        this.decoderCreated = true;
        return 0;
    }

    @nativeFunction(0x48B602B7, 271)
    @I32 sceJpegDeleteMJpeg() {
        if (!this.decoderCreated) return SceKernelErrors.ERROR_JPEG_INVALID_STATE;
        this.decoderCreated = false;
        return 0;
    }

    @nativeFunction(0x7D2F3D7F, 271)
    @I32 sceJpegFinishMJpeg(@THREAD thread: Thread) {
        if (!this.initialized || this.decoderCreated) return SceKernelErrors.ERROR_JPEG_INVALID_STATE;
        this.reset();
        return this.delay(thread, 120);
    }

    private delay(thread: Thread, microseconds: number) {
        if (thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return 0;
        return thread.delay(microseconds, AcceptCallbacks.NO);
    }
}
