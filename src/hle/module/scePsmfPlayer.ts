import type {EmulatorContext} from '../../emu/context';
import {OpenH264Decoder} from '../../core/openh264';
import type {AvcFrame} from '../../core/openh264';
import {PSMF_FRAME_DURATION, PSMF_HEADER_SIZE, PsmfVideoReader, readPsmfHeader} from '../../format/psmf';
import type {PsmfHeader, PsmfVideoTrack} from '../../format/psmf';
import type {Stream} from '../../global/stream';
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from '../../global/utils';
import {SceKernelErrors} from '../SceKernelErrors';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from '../utils';
import {FileOpenFlags} from '../vfs/vfs';
import type {VfsEntry} from '../vfs/vfs';

const INITIALIZED = 1;
const STANDBY = 2;
const PLAYING = 4;
const PLAYBACK_ERROR = 0x100;
const FINISHED = 0x200;
const PLAY = 0;
const PAUSE = 3;
const MIN_TEMP_BUFFER_SIZE = 0x10000;
const WORK_BUFFER_SIZE = 0x285800;
const MIN_WORKER_PRIORITY = 0x10;
const MAX_WORKER_PRIORITY = 0x6d;
const PLAYER_INIT_US = 20000;
const VIDEO_DECODE_US = 3000;
const WARMUP_CALLS = 3;

interface PsmfMedia {
    entry: VfsEntry;
    header: PsmfHeader;
    offset: number;
}

export class scePsmfPlayer {
    private player = 0;
    private nextPlayer = 1;
    private source?: PsmfMedia;
    private playback?: PsmfPlayback;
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
        return this.playback?.status ?? (this.source ? STANDBY : INITIALIZED);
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

    @nativeFunction(0x95A84EE5, 150)
    @I32 scePsmfPlayerStart(@PTR input: Stream | null, @PTR params: Stream | null, @I32 pts: number, @THREAD thread: Thread) {
        const source = this.source;
        if (!this.isPlayer(input) || !source) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (!params || params.available < 24) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const videoCodec = params.readInt32();
        const track = source.header.video[params.readInt32()];
        const audioCodec = params.readInt32();
        const audioStream = params.readInt32();
        const mode = params.readInt32();
        if (videoCodec !== 0 && videoCodec !== 0x0e) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_STREAM;
        if (!track) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_CONFIG;
        if (source.header.audioTracks > 0) {
            if (audioCodec !== 1 && audioCodec !== 0x0f) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_STREAM;
            if (audioStream < 0 || audioStream >= source.header.audioTracks) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_CONFIG;
        }
        if ((mode !== PLAY && mode !== PAUSE) || pts !== 0) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_PARAM;
        const restarting = this.playback?.status === PLAYING;
        this.closePlayback();
        this.playback = new PsmfPlayback(source, track, mode);
        return restarting ? this.waitForWorker(thread, 0, VIDEO_DECODE_US) : 0;
    }

    @nativeFunction(0x1078C008, 150)
    @I32 scePsmfPlayerStop(@PTR input: Stream | null, @THREAD thread: Thread) {
        if (!this.isPlayer(input) || !this.playback) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        this.closePlayback();
        return this.waitForWorker(thread, 0, VIDEO_DECODE_US);
    }

    @nativeFunction(0xA0B8CA55, 150)
    @I32 scePsmfPlayerUpdate(@PTR input: Stream | null) {
        const playback = this.playback;
        if (!this.isPlayer(input) || !playback) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (playback.ended && playback.status === PLAYING) playback.status = FINISHED;
        playback.updates++;
        return 0;
    }

    @nativeFunction(0x3ED62233, 150)
    @I32 scePsmfPlayerGetCurrentPts(@PTR input: Stream | null, @PTR pts: Stream | null) {
        if (!this.isPlayer(input) || !this.source) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (!this.playback?.frame) return SceKernelErrors.ERROR_PSMFPLAYER_NO_MORE_DATA;
        if (!pts || pts.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
        pts.writeUInt32(this.playback.pts);
        return 0;
    }

    @nativeFunction(0xDF089680, 150)
    @I32 scePsmfPlayerGetPsmfInfo(@PTR input: Stream | null, @PTR output: Stream | null) {
        if (!this.isPlayer(input) || !this.source) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (!output || output.available < 20) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const {header} = this.source;
        output.writeUInt32(header.duration - PSMF_FRAME_DURATION);
        output.writeUInt32(header.video.length);
        output.writeUInt32(header.audioTracks);
        output.writeUInt32(header.pcmTracks);
        output.writeUInt32(header.video.every(track => track.hasEntryPoints) ? 0 : 1);
        return 0;
    }

    @nativeFunction(0x46F61F8B, 150)
    @I32 scePsmfPlayerGetVideoData(@PTR input: Stream | null, @PTR output: Stream | null, @THREAD thread: Thread) {
        const playback = this.playback;
        if (!this.isPlayer(input) || !playback) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (!output || output.available < 12) return SceKernelErrors.ERROR_INVALID_POINTER;
        const bufferWidth = output.readInt32();
        const address = output.readUInt32();
        if (bufferWidth < 0) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        const stride = bufferWidth === 0 ? 512 : bufferWidth & ~1;
        if (stride < playback.track.width) return SceKernelErrors.ERROR_INVALID_VALUE;
        if (playback.warmup < WARMUP_CALLS) {
            playback.warmup++;
            return SceKernelErrors.ERROR_PSMFPLAYER_NO_MORE_DATA;
        }

        const memory = this.context.memory;
        if (!memory.isValidAddress(address)) return SceKernelErrors.ERROR_INVALID_POINTER;
        const writeFrame = () => {
            const frame = playback.frame;
            if (!frame) return SceKernelErrors.ERROR_PSMFPLAYER_NO_MORE_DATA;
            if (stride < frame.width) return SceKernelErrors.ERROR_INVALID_VALUE;
            const size = ((frame.height - 1) * stride + frame.width) * 4;
            if (size > memory.availableAfterAddress(address)) return SceKernelErrors.ERROR_INVALID_POINTER;
            const pixels = memory.getPointerU8Array(address, size);
            for (let row = 0; row < frame.height; row++) {
                const start = row * frame.width * 4;
                pixels.set(frame.rgba.subarray(start, start + frame.width * 4), row * stride * 4);
            }
            memory.invalidateDataRange.dispatch(address, address + size);
            output.writeUInt32(playback.pts);
            return 0;
        };

        if (!playback.shouldDecode) return this.waitForWorker(thread, writeFrame(), VIDEO_DECODE_US);
        if (playback.reading) return SceKernelErrors.ERROR_PSMFPLAYER_NO_MORE_DATA;
        if (!thread.state.IC || thread.state.insideInterrupt || !thread.manager.dispatchEnabled) {
            return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        const wait = thread.delay(VIDEO_DECODE_US, AcceptCallbacks.NO);
        let cancelled = false;
        const result = Promise.all([playback.decode(), wait.promise]).then(() => {
            if (cancelled || this.playback !== playback) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
            return writeFrame();
        });
        return new WaitingThreadInfo('scePsmfPlayerGetVideoData', this, result, AcceptCallbacks.NO, Compensate.NO, () => {
            cancelled = true;
            wait.cancel?.();
        });
    }

    @nativeFunction(0xB9848A74, 150)
    @I32 scePsmfPlayerGetAudioData(@PTR input: Stream | null, @U32 address: number) {
        if (!this.isPlayer(input) || !this.playback) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (!this.context.memory.isValidAddress(address)) return SceKernelErrors.ERROR_INVALID_POINTER;
        return SceKernelErrors.ERROR_PSMFPLAYER_NO_MORE_DATA;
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
                if (available < PSMF_HEADER_SIZE) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
                return entry.readChunkAsync(offset, PSMF_HEADER_SIZE).thenFast(data => {
                    if (this.opening !== opening) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
                    if (this.tempBuffer) {
                        const memory = this.context.memory;
                        if (!memory.isValidAddress(this.tempBuffer) || memory.availableAfterAddress(this.tempBuffer) < PSMF_HEADER_SIZE) {
                            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
                        }
                        memory.writeBytes(this.tempBuffer, data);
                    }
                    const header = readPsmfHeader(data, available);
                    if (!header) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
                    this.source = {entry: file.entry, header, offset};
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
        this.closePlayback();
        this.source?.entry.close();
        this.source = undefined;
    }

    private closePlayback() {
        this.playback?.close();
        this.playback = undefined;
    }

    private isPlayer(input: Stream | null) {
        return !!this.player && !!input && input.available >= 4 && input.slice().readUInt32() === this.player;
    }

    private waitForWorker(thread: Thread, result: number, microseconds = PLAYER_INIT_US) {
        if (!thread.state.IC || thread.state.insideInterrupt || !thread.manager.dispatchEnabled) return result;
        return thread.delay(microseconds, AcceptCallbacks.NO, result);
    }
}

class PsmfPlayback {
    status = PLAYING;
    frame?: AvcFrame;
    pts = -PSMF_FRAME_DURATION;
    warmup = 0;
    updates = 0;
    ended = false;
    reading = false;
    private closed = false;
    private decoder?: OpenH264Decoder;
    private reader: PsmfVideoReader;

    constructor(source: PsmfMedia, readonly track: PsmfVideoTrack, private mode: number) {
        const start = source.offset + source.header.offset;
        this.reader = new PsmfVideoReader(source.header.size, track.id, (offset, size) =>
            this.closed ? Promise.resolve(new ArrayBuffer(0)) : source.entry.readChunkAsync(start + offset, size));
    }

    get shouldDecode() {
        return this.status === PLAYING && !this.ended && (!this.frame || (this.mode === PLAY && this.updates >= 2));
    }

    async decode() {
        this.reading = true;
        this.updates = 0;
        try {
            const decoder = this.decoder ?? await OpenH264Decoder.create();
            if (this.closed) {
                decoder.close();
                return;
            }
            this.decoder = decoder;
            while (!this.closed) {
                const unit = await this.reader.nextUnit();
                if (this.closed) return;
                const frame = unit ? decoder.decode(unit) : decoder.flush();
                if (frame) {
                    this.frame = frame;
                    this.pts += PSMF_FRAME_DURATION;
                    return;
                }
                if (!unit) {
                    this.ended = true;
                    decoder.close();
                    return;
                }
            }
        } catch (error) {
            if (!this.closed) {
                this.status = PLAYBACK_ERROR;
                this.decoder?.close();
                console.warn('PSMF video decode failed', error);
            }
        } finally {
            this.reading = false;
        }
    }

    close() {
        this.closed = true;
        this.decoder?.close();
    }
}
