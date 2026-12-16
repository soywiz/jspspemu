import type {EmulatorContext} from '../../emu/context';
import {OpenH264Decoder, writeVideoPixels} from '../../core/openh264';
import type {AvcFrame} from '../../core/openh264';
import {PixelConverter, PixelFormat} from '../../core/pixelformat';
import {PSMF_AUDIO_DURATION, PSMF_FRAME_DURATION, PSMF_HEADER_SIZE, PsmfAtracReader,
    PsmfProgramReader, PsmfVideoReader, readPsmfHeader} from '../../format/psmf';
import type {PsmfHeader, PsmfVideoTrack} from '../../format/psmf';
import {Stream} from '../../global/stream';
import {AcceptCallbacks, Compensate, PromiseFast, WaitingThreadInfo} from '../../global/utils';
import {Atrac3plusDecoder} from '../../me/atrac3plus/Atrac3plusDecoder';
import {SceKernelErrors} from '../SceKernelErrors';
import {MemoryPartition, OutOfMemoryError} from '../manager/memory';
import {PspThreadAttributes} from '../manager/thread';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, PTR, STRING, THREAD, U32} from '../utils';
import {FileOpenFlags} from '../vfs/vfs';
import type {VfsEntry} from '../vfs/vfs';
import {registerStateCallback, registerStateTypes} from "../../global/state_callback";
import type {PsmfPacket} from '../../format/psmf';

const INITIALIZED = 1;
const STANDBY = 2;
const PLAYING = 4;
const PLAYBACK_ERROR = 0x100;
const FINISHED = 0x200;
const PLAY = 0;
const SLOW_MOTION = 1;
const STEP_FRAME = 2;
const PAUSE = 3;
const MIN_TEMP_BUFFER_SIZE = 0x10000;
const WORK_BUFFER_SIZE = 0x285800;
const MIN_WORKER_PRIORITY = 0x10;
const MAX_WORKER_PRIORITY = 0x6d;
const PLAYER_INIT_US = 20000;
const VIDEO_DECODE_US = 3000;
const AUDIO_DECODE_US = 2300;
const LOOP_RESTART_US = 300000;
const AUDIO_OUTPUT_SIZE = 8192; // 2048 stereo 16-bit samples
const WARMUP_CALLS = 3;
const PLAYER_CONTEXT_SIZE = 0x210;
const INITIAL_VIDEO_UPDATES = 6;
const PLAYER_RING_SIZE = 500 * PSMF_HEADER_SIZE;

class PsmfMedia {
    private static readonly readProgram = registerStateCallback('psmf.readProgram', (
        {media, start, canRead}: {media: PsmfMedia, start: number, canRead: () => boolean}, offset: number, size: number,
    ) => canRead() ? media.entry.readChunkAsync(start + offset, size) : Promise.resolve(new ArrayBuffer(0)));
    private static readonly notePacket = registerStateCallback('psmf.notePacket', (media: PsmfMedia, packet: PsmfPacket) => {
        if (packet.substreamId === undefined) media.video.add(packet.streamId);
        else media.audio.add(packet.substreamId);
    });
    readonly video = new Set<number>();
    readonly audio = new Set<number>();
    private scannedEntireProgram = false;

    constructor(readonly entry: VfsEntry, readonly header: PsmfHeader, private offset: number) { }

    openProgram(canRead: () => boolean, size = this.header.size) {
        const start = this.offset + this.header.offset;
        return new PsmfProgramReader(size, PsmfMedia.readProgram({media: this, start, canRead}), PsmfMedia.notePacket(this));
    }

    async inspectTracks(canRead: () => boolean) {
        // A PSMF can declare extra tracks that have no packets in its program stream.
        const size = Math.min(this.header.size, PLAYER_RING_SIZE);
        const program = this.openProgram(canRead, size);
        while (await program.nextPacket()) {
            if (this.header.video.every(track => this.video.has(track.id)) &&
                this.header.audio.every(track => this.audio.has(track))) return;
        }
        this.scannedEntireProgram = size === this.header.size && canRead();
    }

    missingAudio(track: number) {
        return track >= 0 && this.scannedEntireProgram && !this.audio.has(this.header.audio[track]);
    }
}

export class scePsmfPlayer {
    private player = 0;
    private playerBlock?: MemoryPartition;
    private source?: PsmfMedia;
    private playback?: PsmfPlayback;
    private workerPriority = MIN_WORKER_PRIORITY;
    private finishWorker?: Thread;
    private opening?: object;
    private tempBuffer = 0;
    private loop = false;
    private pixelFormat = PixelFormat.RGBA_8888;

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
        try {
            this.playerBlock = this.context.memoryManager.userPartition.allocateHigh(PLAYER_CONTEXT_SIZE + 4, 'PSMF player', 16);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
            throw error;
        }
        this.player = this.playerBlock.low + PLAYER_CONTEXT_SIZE;
        this.context.memory.memset(this.playerBlock.low, 0, PLAYER_CONTEXT_SIZE);
        this.context.memory.writeInt32(this.player, this.playerBlock.low);
        this.workerPriority = priority;
        this.tempBuffer = 0;
        this.loop = false;
        this.pixelFormat = PixelFormat.RGBA_8888;
        output.writeUInt32(this.player);
        return this.waitForWorker(thread, 0);
    }

    @nativeFunction(0x9B71A274, 150)
    @I32 scePsmfPlayerDelete(@PTR input: Stream | null, @THREAD thread: Thread) {
        if (!this.isPlayer(input)) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        this.closeMedia();
        this.playerBlock?.deallocate();
        this.playerBlock = undefined;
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
        return this.isPlayer(input) ? AUDIO_OUTPUT_SIZE : SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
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
    @I32 scePsmfPlayerReleasePsmf(@PTR input: Stream | null, @THREAD thread: Thread) {
        if (!this.isPlayer(input) || !this.source) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        this.closeMedia();
        return this.waitForWorker(thread, 0, VIDEO_DECODE_US);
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
        const videoStream = params.readInt32();
        const track = source.header.video[videoStream];
        const audioCodec = params.readInt32();
        const audioStream = params.readInt32();
        const mode = params.readInt32();
        const speed = params.readInt32();
        if (videoCodec !== 0 && videoCodec !== 0x0e) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_STREAM;
        if (!track) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_CONFIG;
        if (source.header.audio.length > 0) {
            if (audioCodec !== 1 && audioCodec !== 0x0f) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_STREAM;
            if (audioStream < 0 || audioStream >= source.header.audio.length) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_CONFIG;
        }
        if (mode < PLAY || mode > PAUSE || pts !== 0) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_PARAM;
        const previous = this.playback;
        this.closePlayback();
        const playback = new PsmfPlayback(source, track, mode, speed, videoStream, source.header.audio.length ? audioStream : -1);
        if (previous) playback.preserveDisplayedFrame(previous);
        this.playback = playback;
        return previous?.status === PLAYING ? this.waitForWorker(thread, 0, VIDEO_DECODE_US) : 0;
    }

    @nativeFunction(0x1078C008, 150)
    @I32 scePsmfPlayerStop(@PTR input: Stream | null, @THREAD thread: Thread) {
        const playback = this.playback;
        if (!this.isPlayer(input) || !playback) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        const needsWorker = !playback.visibleFrame || playback.reading || playback.ended || playback.audioStream >= 0;
        this.closePlayback();
        return needsWorker ? this.waitForWorker(thread, 0, VIDEO_DECODE_US) : 0;
    }

    @nativeFunction(0x2BEB1569, 150)
    @I32 scePsmfPlayerBreak(@PTR input: Stream | null) {
        if (!this.isPlayer(input)) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        this.cancelFinish();
        return 0;
    }

    @nativeFunction(0xA0B8CA55, 150)
    @I32 scePsmfPlayerUpdate(@PTR input: Stream | null, @THREAD thread: Thread) {
        const playback = this.playback;
        if (!this.isPlayer(input) || !playback) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        const finish = playback.ended && playback.status === PLAYING && playback.updates >= 1;
        playback.updates++;
        playback.updateSerial++;
        if (!finish || this.finishWorker) return 0;
        if (this.loop) {
            playback.loopRestartAt ??= thread.manager.clock.microseconds + LOOP_RESTART_US;
            if (thread.manager.clock.microseconds < playback.loopRestartAt) return 0;
            this.closePlayback();
            this.playback = playback.repeat();
            return 0;
        }

        let worker: Thread;
        try {
            worker = thread.manager.create('scePsmfPlayer', 0, this.workerPriority, 0x200, PspThreadAttributes.Kernel,
                this.context.memoryManager.kernelPartition);
        } catch (error) {
            if (error instanceof OutOfMemoryError) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
            throw error;
        }
        this.finishWorker = worker;
        worker.kernelEntry = () => {
            this.cancelFinish();
            playback.status = FINISHED;
        };
        worker.start();
        return thread.rescheduleAfterWake(worker.priority < thread.priority);
    }

    @nativeFunction(0x3ED62233, 150)
    @I32 scePsmfPlayerGetCurrentPts(@PTR input: Stream | null, @PTR pts: Stream | null) {
        if (!this.isPlayer(input) || !this.source) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (!this.playback?.visibleFrame) return SceKernelErrors.ERROR_PSMFPLAYER_NO_MORE_DATA;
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
        output.writeUInt32(header.audio.length);
        output.writeUInt32(header.pcmTracks);
        output.writeUInt32(header.video.every(track => track.hasEntryPoints) ? 0 : 1);
        return 0;
    }

    @nativeFunction(0x9FF2B2E7, 150)
    @I32 scePsmfPlayerGetCurrentVideoStream(@PTR input: Stream | null, @PTR codec: Stream | null, @PTR streamNumber: Stream | null) {
        const stream = this.playback?.videoStream ?? -1;
        return this.writeStreamInfo(input, codec, streamNumber, stream, 0);
    }

    @nativeFunction(0x68F07175, 150)
    @I32 scePsmfPlayerGetCurrentAudioStream(@PTR input: Stream | null, @PTR codec: Stream | null, @PTR streamNumber: Stream | null) {
        const stream = this.playback?.audioStream ?? -1;
        return this.writeStreamInfo(input, codec, streamNumber, stream, 1);
    }

    @nativeFunction(0x8A9EBDCD, 150)
    @I32 scePsmfPlayerSelectVideo(@PTR input: Stream | null, @THREAD thread: Thread) {
        return this.selectStream(input, false, undefined, thread);
    }

    @nativeFunction(0x75F03FA2, 150)
    @I32 scePsmfPlayerSelectSpecificVideo(@PTR input: Stream | null, @I32 codec: number, @I32 stream: number, @THREAD thread: Thread) {
        return this.selectStream(input, false, {codec, stream}, thread);
    }

    @nativeFunction(0xB8D10C56, 150)
    @I32 scePsmfPlayerSelectAudio(@PTR input: Stream | null, @THREAD thread: Thread) {
        return this.selectStream(input, true, undefined, thread);
    }

    @nativeFunction(0x85461EFF, 150)
    @I32 scePsmfPlayerSelectSpecificAudio(@PTR input: Stream | null, @I32 codec: number, @I32 stream: number, @THREAD thread: Thread) {
        return this.selectStream(input, true, {codec, stream}, thread);
    }

    @nativeFunction(0xF3EFAA91, 150)
    @I32 scePsmfPlayerGetCurrentPlayMode(@PTR input: Stream | null, @PTR mode: Stream | null, @PTR speed: Stream | null) {
        if (!this.isPlayer(input)) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (mode && mode.available >= 4) mode.writeInt32(this.playback?.mode ?? PLAY);
        if (speed && speed.available >= 4) speed.writeInt32(this.playback?.speed ?? 1);
        return 0;
    }

    @nativeFunction(0xA3D81169, 150)
    @I32 scePsmfPlayerChangePlayMode(@PTR input: Stream | null, @I32 mode: number, @I32 _speed: number) {
        const playback = this.playback;
        if (!this.isPlayer(input) || !playback) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (mode < PLAY || mode > 5) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_CONFIG;
        if (mode > PAUSE) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_STREAM;
        playback.changeMode(mode);
        return 0;
    }

    @nativeFunction(0x1E57A8E7, 150)
    @I32 scePsmfPlayerConfigPlayer(@PTR input: Stream | null, @I32 key: number, @I32 value: number) {
        if (!this.isPlayer(input)) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        switch (key) {
            case 0:
                if (value !== 0 && value !== 1) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_PARAM;
                this.loop = value === 0;
                if (this.loop) this.cancelFinish();
                else if (this.playback) this.playback.loopRestartAt = undefined;
                return 0;
            case 1:
                if (value < -1 || value > PixelFormat.RGBA_8888) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_PARAM;
                this.pixelFormat = value === -1 ? PixelFormat.RGBA_8888 : value;
                return 0;
            default:
                return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_CONFIG;
        }
    }

    private writeStreamInfo(input: Stream | null, codec: Stream | null, streamNumber: Stream | null, stream: number, codecId: number) {
        if (!this.isPlayer(input) || !this.source) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        if (codec && codec.available >= 4) codec.writeInt32(stream < 0 ? -1 : codecId);
        if (streamNumber && streamNumber.available >= 4) streamNumber.writeInt32(stream);
        return 0;
    }

    private selectStream(input: Stream | null, audio: boolean, requested: {codec: number; stream: number} | undefined, thread: Thread) {
        const {source, playback} = this;
        if (!this.isPlayer(input) || !source || !playback || playback.status !== PLAYING) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        const count = audio ? source.header.audio.length : source.header.video.length;
        if (count < 2) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_STREAM;
        const current = audio ? playback.audioStream : playback.videoStream;
        const next = requested ? requested.stream : (current + 1) % count;
        if (next < 0 || next >= count) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_CONFIG;
        if (requested && requested.codec !== Number(audio) && requested.codec !== (audio ? 0x0f : 0x0e)) {
            return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_STREAM;
        }
        if (audio) {
            if (!source.audio.has(source.header.audio[next])) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_STREAM;
            playback.selectAudio(next);
        } else {
            const track = source.header.video[next];
            if (!source.video.has(track.id)) return SceKernelErrors.ERROR_PSMFPLAYER_INVALID_STREAM;
            if (next !== current) {
                const replacement = playback.reselect(track, next);
                this.closePlayback();
                this.playback = replacement;
            }
        }
        return requested && next !== current ? this.waitForWorker(thread, 0, 100) : 0;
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
        if (playback.warmup < WARMUP_CALLS && playback.updateSerial < INITIAL_VIDEO_UPDATES) {
            playback.warmup++;
            return SceKernelErrors.ERROR_PSMFPLAYER_NO_MORE_DATA;
        }
        playback.warmup = WARMUP_CALLS;

        const memory = this.context.memory;
        if (!memory.isValidAddress(address)) return SceKernelErrors.ERROR_INVALID_POINTER;
        const writeFrame = () => {
            const frame = playback.visibleFrame;
            if (!frame) return SceKernelErrors.ERROR_PSMFPLAYER_NO_MORE_DATA;
            if (stride < frame.width) return SceKernelErrors.ERROR_INVALID_VALUE;
            const size = PixelConverter.getSizeInBytes(this.pixelFormat, (frame.height - 1) * stride + frame.width);
            if (size > memory.availableAfterAddress(address)) return SceKernelErrors.ERROR_INVALID_POINTER;
            if (playback.needsFrameCopy(frame, address, stride, this.pixelFormat)) {
                writeVideoPixels(memory.getPointerU8Array(address, size), frame, stride, this.pixelFormat);
                memory.invalidateDataRange.dispatch(address, address + size);
            }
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
    @I32 scePsmfPlayerGetAudioData(@PTR input: Stream | null, @U32 address: number, @THREAD thread: Thread) {
        const playback = this.playback;
        if (!this.isPlayer(input) || !playback) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
        const memory = this.context.memory;
        if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < AUDIO_OUTPUT_SIZE) {
            return SceKernelErrors.ERROR_INVALID_POINTER;
        }
        const audio = playback.getAudio();
        if (!audio || audio.reading || audio.ended) return SceKernelErrors.ERROR_PSMFPLAYER_NO_MORE_DATA;
        if (!thread.state.IC || thread.state.insideInterrupt || !thread.manager.dispatchEnabled) {
            return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        const wait = thread.delay(AUDIO_DECODE_US, AcceptCallbacks.NO);
        let cancelled = false;
        const result = Promise.all([audio.nextSamples(), wait.promise]).then(([samples]) => {
            if (cancelled || audio.closed) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
            if (!samples) return SceKernelErrors.ERROR_PSMFPLAYER_NO_MORE_DATA;
            memory.getPointerU8Array(address, AUDIO_OUTPUT_SIZE).set(samples);
            memory.invalidateDataRange.dispatch(address, address + AUDIO_OUTPUT_SIZE);
            return 0;
        });
        return new WaitingThreadInfo('scePsmfPlayerGetAudioData', this, result, AcceptCallbacks.NO, Compensate.NO, () => {
            cancelled = true;
            wait.cancel?.();
        });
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
                    }
                    // The software demuxer reads the header directly from the file buffer.
                    const header = readPsmfHeader(data, available);
                    if (!header) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
                    const media = new PsmfMedia(file.entry, header, offset);
                    const complete = () => {
                        if (this.opening !== opening) return SceKernelErrors.ERROR_PSMFPLAYER_NOT_INITIALIZED;
                        this.source = media;
                        entry = undefined;
                        return 0;
                    };
                    if (header.video.length < 2 && header.audio.length < 2) return complete();
                    return PromiseFast.fromPromise(media.inspectTracks(() => this.opening === opening)).thenFast(complete);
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
        this.cancelFinish();
        this.playback?.close();
        this.playback = undefined;
    }

    private cancelFinish() {
        const worker = this.finishWorker;
        if (!worker) return;
        this.finishWorker = undefined;
        worker.stop('PSMF finish worker ended');
        worker.delete();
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
    private static readonly canRead = registerStateCallback('psmf.canReadVideo', (playback: PsmfPlayback) => !playback.closed);
    status = PLAYING;
    private frame?: AvcFrame;
    pts = -PSMF_FRAME_DURATION;
    warmup = 0;
    updates = 0;
    updateSerial = 0;
    ended = false;
    loopRestartAt?: number;
    reading = false;
    private closed = false;
    private decoder?: OpenH264Decoder;
    private flushedFrame?: AvcFrame;
    private reader: PsmfVideoReader;
    private audio?: PsmfAudioPlayback;
    private audioStartPts = 0;
    private stepPending = false;
    private lastCopy?: {frame: AvcFrame; address: number; stride: number; format: PixelFormat; remaining: number; update: number};
    private decodedPts = -PSMF_FRAME_DURATION;
    private skipThroughPts = -PSMF_FRAME_DURATION;

    constructor(private source: PsmfMedia, readonly track: PsmfVideoTrack, public mode: number, readonly speed: number,
        readonly videoStream: number, public audioStream: number) {
        this.reader = new PsmfVideoReader(source.openProgram(PsmfPlayback.canRead(this)), track.id);
    }

    changeMode(mode: number) {
        if (this.mode !== mode) this.lastCopy = undefined;
        // Switching out of normal playback leaves one queued picture to present.
        this.stepPending = mode === STEP_FRAME || (mode === PAUSE && this.mode !== PAUSE);
        this.mode = mode;
    }

    needsFrameCopy(frame: AvcFrame, address: number, stride: number, format: PixelFormat) {
        if (this.lastCopy?.frame !== frame || this.lastCopy.address !== address ||
            this.lastCopy.stride !== stride || this.lastCopy.format !== format) {
            const copies = this.mode === SLOW_MOTION || this.mode === STEP_FRAME ? 2 : 1;
            this.lastCopy = {frame, address, stride, format, remaining: copies, update: -1};
        }
        // Direct reads without an intervening update can redraw the current picture.
        const copy = this.lastCopy.remaining > 0 || this.status !== PLAYING || this.lastCopy.update === this.updateSerial;
        this.lastCopy.update = this.updateSerial;
        if (this.lastCopy.remaining > 0) this.lastCopy.remaining--;
        return copy;
    }

    get visibleFrame() {
        // The player waits for both selected streams to become ready before presenting a frame.
        return this.source.missingAudio(this.audioStream) ? undefined : this.frame;
    }

    preserveDisplayedFrame(previous: PsmfPlayback) {
        this.frame = previous.visibleFrame;
        if (this.frame) this.pts = previous.pts;
    }

    repeat() {
        const playback = new PsmfPlayback(this.source, this.track, this.mode, this.speed, this.videoStream, this.audioStream);
        playback.warmup = this.warmup;
        return playback;
    }

    reselect(track: PsmfVideoTrack, stream: number) {
        const playback = new PsmfPlayback(this.source, track, this.mode, this.speed, stream, this.audioStream);
        playback.preserveDisplayedFrame(this);
        playback.skipThroughPts = playback.pts;
        playback.warmup = this.warmup;
        playback.audio = this.audio;
        playback.audioStartPts = this.audioStartPts;
        this.audio = undefined;
        return playback;
    }

    selectAudio(stream: number) {
        if (this.audioStream === stream) return;
        if (this.audio) this.audio.closed = true;
        this.audio = undefined;
        this.audioStream = stream;
        this.audioStartPts = Math.max(0, this.pts);
    }

    getAudio() {
        if (this.audioStream < 0 || this.source.missingAudio(this.audioStream) || this.mode === PAUSE || this.warmup < WARMUP_CALLS) return;
        return this.audio ??= new PsmfAudioPlayback(this.source, this.audioStream, this.audioStartPts);
    }

    get shouldDecode() {
        if (this.status !== PLAYING || this.ended) return false;
        if (!this.frame) return true;
        switch (this.mode) {
            case PLAY: return this.audio?.pts === undefined || this.audio.ended ? this.updates >= 2 :
                this.pts + PSMF_FRAME_DURATION <= this.audio.pts;
            case SLOW_MOTION: return this.updates >= 6;
            case STEP_FRAME:
            case PAUSE: return this.stepPending && this.updates >= 2;
            default: return false;
        }
    }

    async decode() {
        this.reading = true;
        this.updates = 0;
        this.stepPending = false;
        try {
            const decoder = this.decoder ?? await OpenH264Decoder.create();
            if (this.closed) {
                decoder.close();
                return;
            }
            this.decoder = decoder;
            for (let skipped = 0; !this.closed && skipped < 8;) {
                const unit = await this.reader.nextUnit();
                if (this.closed) return;
                const frame = unit ? decoder.decode(unit) : this.flushedFrame ?? decoder.flush();
                if (!unit) {
                    this.flushedFrame = frame ? decoder.flush() : undefined;
                    if (!this.flushedFrame) {
                        this.ended = true;
                        decoder.close();
                    }
                }
                if (frame) {
                    this.decodedPts += PSMF_FRAME_DURATION;
                    if (this.decodedPts > this.skipThroughPts) {
                        this.frame = frame;
                        this.pts = this.decodedPts;
                        return;
                    }
                    // Bound the work per syscall when catching a newly selected track up.
                    skipped++;
                }
                if (this.ended) return;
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
        if (this.audio) this.audio.closed = true;
    }
}

class PsmfAudioPlayback {
    private static readonly canRead = registerStateCallback('psmf.canReadAudio', (playback: PsmfAudioPlayback) => !playback.closed);
    closed = false;
    reading = false;
    ended = false;
    pts?: number;
    private nextPts = 0;
    private reader: PsmfAtracReader;
    private decoder?: Atrac3plusDecoder;

    constructor(private source: PsmfMedia, track: number, private startPts: number) {
        this.reader = new PsmfAtracReader(source.openProgram(PsmfAudioPlayback.canRead(this)), source.header.audio[track]);
    }

    async nextSamples() {
        this.reading = true;
        try {
            for (let skipped = 0; !this.closed && skipped < 8; skipped++) {
                const frame = await this.reader.nextFrame();
                if (this.closed) return;
                if (!frame) {
                    this.ended = true;
                    return;
                }
                const pts = frame.pts === undefined ? this.nextPts : frame.pts - this.source.header.startPts;
                this.nextPts = pts + PSMF_AUDIO_DURATION;
                if (!this.decoder) {
                    this.decoder = new Atrac3plusDecoder();
                    this.decoder.init(frame.bytes.length, 2, 2, 0);
                }
                const pcm = Stream.fromSize(AUDIO_OUTPUT_SIZE);
                const consumed = this.decoder.decode({read8: offset => frame.bytes[offset] ?? 0}, 0, frame.bytes.length, pcm);
                if (consumed < 0 || pcm.position !== AUDIO_OUTPUT_SIZE) continue;
                if (pts < this.startPts) continue;
                this.pts = pts;
                pcm.position = 0;
                return pcm.readBytes(AUDIO_OUTPUT_SIZE);
            }
        } catch (error) {
            this.ended = true;
            if (!this.closed) console.warn('PSMF audio decode failed', error);
        } finally {
            this.reading = false;
        }
    }
}

registerStateTypes('hle.psmf', {PsmfMedia, PsmfPlayback, PsmfAudioPlayback});
