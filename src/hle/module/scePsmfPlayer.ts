import type {EmulatorContext} from '../../emu/context';
import type {Stream} from '../../global/stream';
import {AcceptCallbacks} from '../../global/utils';
import {SceKernelErrors} from '../SceKernelErrors';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, PTR, THREAD} from '../utils';

const INITIALIZED = 1;
const WORK_BUFFER_SIZE = 0x285800;
const MIN_WORKER_PRIORITY = 0x10;
const MAX_WORKER_PRIORITY = 0x6d;
const PLAYER_INIT_US = 20000;

export class scePsmfPlayer {
    private player = 0;
    private nextPlayer = 1;

    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x235D8787, 150)
    @I32 scePsmfPlayerCreate(@PTR output: Stream | null, @PTR input: Stream | null, @THREAD thread: Thread) {
        if (!output || output.available < 4 || !input || input.available < 12) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        const handle = output.slice();
        handle.writeUInt32(0);
        const buffer = input.readUInt32();
        const size = input.readUInt32();
        const priority = input.readInt32();
        if (!this.context.memory.isValidAddress(buffer)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (size < WORK_BUFFER_SIZE) return SceKernelErrors.ERROR_PSMFPLAYER_BUFFER_SIZE;
        if (priority < MIN_WORKER_PRIORITY || priority > MAX_WORKER_PRIORITY + 1) {
            return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_PARAM;
        }
        // The player accepts this upper priority in its initial check, then fails during worker setup.
        if (priority > MAX_WORKER_PRIORITY) {
            return this.waitForWorker(thread, SceKernelErrors.ERROR_PSMFPLAYER_INVALID_PARAM);
        }
        if (this.player) return SceKernelErrors.ERROR_MPEG_ALREADY_INITIALIZED;
        this.player = this.nextPlayer++;
        output.writeUInt32(this.player);
        return this.waitForWorker(thread, 0);
    }

    @nativeFunction(0x9B71A274, 150)
    @I32 scePsmfPlayerDelete(@PTR input: Stream | null, @THREAD thread: Thread) {
        if (!this.isPlayer(input)) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        this.player = 0;
        input!.writeUInt32(0);
        return this.waitForWorker(thread, 0);
    }

    @nativeFunction(0xF8EF08A6, 150)
    @I32 scePsmfPlayerGetCurrentStatus(@PTR input: Stream | null) {
        return this.isPlayer(input) ? INITIALIZED : SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
    }

    @nativeFunction(0x3EA82A4B, 150)
    @I32 scePsmfPlayerGetAudioOutSize(@PTR input: Stream | null) {
        return this.isPlayer(input) ? 8192 : SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
    }

    private isPlayer(input: Stream | null) {
        return !!this.player && !!input && input.available >= 4 && input.slice().readUInt32() === this.player;
    }

    private waitForWorker(thread: Thread, result: number) {
        if (!thread.state.IC || thread.state.insideInterrupt || !thread.manager.dispatchEnabled) return result;
        return thread.delay(PLAYER_INIT_US, AcceptCallbacks.NO, result);
    }
}
