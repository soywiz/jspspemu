import type {EmulatorContext} from '../../emu/context';
import type {Stream} from '../../global/stream';
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from '../../global/utils';
import {SceKernelErrors} from '../SceKernelErrors';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from '../utils';
import {FileOpenFlags} from '../vfs/vfs';
import type {VfsEntry} from '../vfs/vfs';

const INITIALIZED = 1;
const STANDBY = 2;
const HEADER_SIZE = 2048;
const MIN_TEMP_BUFFER_SIZE = 0x10000;
const WORK_BUFFER_SIZE = 0x285800;
const MIN_WORKER_PRIORITY = 0x10;
const MAX_WORKER_PRIORITY = 0x6d;
const PLAYER_INIT_US = 20000;

export class scePsmfPlayer {
    private player = 0;
    private nextPlayer = 1;
    private source?: VfsEntry;
    private opening?: object;
    private tempBuffer = 0;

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
        this.tempBuffer = 0;
        output.writeUInt32(this.player);
        return this.waitForWorker(thread, 0);
    }

    @nativeFunction(0x9B71A274, 150)
    @I32 scePsmfPlayerDelete(@PTR input: Stream | null, @THREAD thread: Thread) {
        if (!this.isPlayer(input)) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        this.closeMedia();
        this.player = 0;
        input!.writeUInt32(0);
        return this.waitForWorker(thread, 0);
    }

    @nativeFunction(0xF8EF08A6, 150)
    @I32 scePsmfPlayerGetCurrentStatus(@PTR input: Stream | null) {
        if (!this.isPlayer(input)) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        return this.source ? STANDBY : INITIALIZED;
    }

    @nativeFunction(0x3EA82A4B, 150)
    @I32 scePsmfPlayerGetAudioOutSize(@PTR input: Stream | null) {
        return this.isPlayer(input) ? 8192 : SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
    }

    @nativeFunction(0x3D6D25A9, 150)
    @I32 scePsmfPlayerSetPsmf(@PTR input: Stream | null, @STRING filename: string | null, @THREAD thread: Thread) {
        return this.openMedia(input, filename, 0, thread, AcceptCallbacks.NO);
    }

    @nativeFunction(0x58B83577, 150)
    @I32 scePsmfPlayerSetPsmfCB(@PTR input: Stream | null, @STRING filename: string | null, @THREAD thread: Thread) {
        return this.openMedia(input, filename, 0, thread, AcceptCallbacks.YES);
    }

    @nativeFunction(0x76C0F4AE, 150)
    @I32 scePsmfPlayerSetPsmfOffset(@PTR input: Stream | null, @STRING filename: string | null, @I32 offset: number, @THREAD thread: Thread) {
        return this.openMedia(input, filename, offset, thread, AcceptCallbacks.NO);
    }

    @nativeFunction(0xA72DB4F9, 150)
    @I32 scePsmfPlayerSetPsmfOffsetCB(@PTR input: Stream | null, @STRING filename: string | null, @I32 offset: number, @THREAD thread: Thread) {
        return this.openMedia(input, filename, offset, thread, AcceptCallbacks.YES);
    }

    @nativeFunction(0xE792CD94, 150)
    @I32 scePsmfPlayerReleasePsmf(@PTR input: Stream | null) {
        if (!this.isPlayer(input) || !this.source) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        this.closeMedia();
        return 0;
    }

    @nativeFunction(0x2D0E4E0A, 150)
    @I32 scePsmfPlayerSetTempBuf(@PTR input: Stream | null, @U32 address: number, @U32 size: number) {
        if (!this.isPlayer(input) || this.source || this.opening) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (size < MIN_TEMP_BUFFER_SIZE) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_PARAM;
        this.tempBuffer = address;
        return 0;
    }

    private openMedia(input: Stream | null, filename: string | null, offset: number, thread: Thread, callbacks: AcceptCallbacks) {
        if (!this.isPlayer(input) || this.source || this.opening) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (!filename) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_PARAM;
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        if (offset < 0) return thread.delay(1100, callbacks, SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT);

        const opening = this.opening = {};
        let entry: VfsEntry | undefined;
        const cancel = () => {
            if (this.opening === opening) this.opening = undefined;
        };
        const result = PromiseFast.resolve().thenFast(() => this.context.fileManager.openAsync(filename, FileOpenFlags.Read, 0))
            .thenFast(file => {
                entry = file.entry;
                const available = entry.size - offset;
                if (available < HEADER_SIZE) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
                return entry.readChunkAsync(offset, HEADER_SIZE).thenFast(data => {
                    if (this.opening !== opening) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
                    if (this.tempBuffer) {
                        const memory = this.context.memory;
                        if (!memory.isValidAddress(this.tempBuffer) || memory.availableAfterAddress(this.tempBuffer) < HEADER_SIZE) {
                            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
                        }
                        memory.writeBytes(this.tempBuffer, data);
                    }
                    if (!validHeader(data, available)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
                    this.source = file.entry;
                    entry = undefined;
                    return 0;
                });
            }).catch(() => SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT).thenFast(result => {
                cancel();
                entry?.close();
                return result;
            });
        return new WaitingThreadInfo('scePsmfPlayerSetPsmf', this, result, callbacks, Compensate.NO, cancel);
    }

    private closeMedia() {
        this.opening = undefined;
        this.source?.close();
        this.source = undefined;
    }

    private isPlayer(input: Stream | null) {
        return !!this.player && !!input && input.available >= 4 && input.slice().readUInt32() === this.player;
    }

    private waitForWorker(thread: Thread, result: number) {
        if (!thread.state.IC || thread.state.insideInterrupt || !thread.manager.dispatchEnabled) return result;
        return thread.delay(PLAYER_INIT_US, AcceptCallbacks.NO, result);
    }
}

function validHeader(data: ArrayBuffer, available: number) {
    if (data.byteLength < HEADER_SIZE) return false;
    const header = new DataView(data);
    if (header.getUint32(0) !== 0x50534d46) return false; // PSMF
    const streamOffset = header.getUint32(8);
    const streamSize = header.getUint32(12);
    const streamCount = header.getUint16(0x80);
    return streamOffset >= HEADER_SIZE && streamSize <= available - streamOffset &&
        streamCount > 0 && 0x82 + streamCount * 16 <= HEADER_SIZE;
}
