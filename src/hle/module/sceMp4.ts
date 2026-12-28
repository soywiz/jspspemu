import type {EmulatorContext} from '../../emu/context';
import {readMp4AvcSample, readMp4AvcTracks, readMp4BoxHeader} from '../../format/mp4';
import type {Mp4AvcSample, Mp4AvcTrack} from '../../format/mp4';
import type {Stream} from '../../global/stream';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import type {Thread} from '../manager/thread';
import {I32, PTR, THREAD, U32, nativeFunction} from '../utils';

const videoTrackType = 0x11;
const mediaTimescale = 90000;

function mediaTicks(ticks: number, track: Mp4AvcTrack) { return Math.round(ticks * mediaTimescale / track.timescale); }

function writeTimestamp(output: Stream, ticks: number) {
    output.writeUInt32(Math.floor(ticks / 0x100000000)).writeUInt32(ticks);
}

interface FileCallbacks {
    argument: number;
    seek: number;
    read: number;
}

interface SampleBuffer {
    count: number;
    maxSampleSize: number;
    capacity: number;
    used: number;
    samples: {index: number; sample: Mp4AvcSample; bytes: Uint8Array}[];
}

interface Track {
    video: Mp4AvcTrack;
    file: FileCallbacks;
    next: number;
    buffer?: SampleBuffer;
    reading?: object;
    sendHeaders: boolean;
}

interface Movie {
    file: FileCallbacks;
    scratch: number;
    scratchSize: number;
    video: Mp4AvcTrack[];
    tracks: Map<number, Track>;
    reading?: boolean;
}

export class sceMp4 {
    private initialized = false;
    private readonly movies = new Map<number, Movie>();

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x68651CBC, 150)
    @I32 sceMp4Init() {
        if (this.initialized) return Errors.ERROR_MP4_ALREADY_INIT;
        this.initialized = true;
        return 0;
    }

    @nativeFunction(0x9042B257, 150)
    @I32 sceMp4Finish() {
        this.initialized = false;
        this.movies.clear();
        return 0;
    }

    @nativeFunction(0xB1221EE7, 150)
    @I32 sceMp4Create(@U32 handle: number, @PTR callbacks: Stream | null, @U32 scratch: number, @I32 scratchSize: number,
                      @THREAD thread: Thread) {
        if (!this.initialized) return Errors.ERROR_MP4_NOT_INIT;
        if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        const file = this.readCallbacks(callbacks);
        const memory = this.context.memory;
        if (!handle || this.movies.has(handle) || !memory.isValidAddress(handle) || !file || scratchSize < 16 || !memory.isValidAddress(scratch) ||
            scratchSize > memory.availableAfterAddress(scratch)) return Errors.ERROR_MP4_INVALID_VALUE;
        const movie: Movie = {file, scratch, scratchSize, video: [], tracks: new Map()};
        this.movies.set(handle, movie);
        const finish = (result: number) => {
            if (result !== 0 && this.movies.get(handle) === movie) this.movies.delete(handle);
            thread.state.V0 = result;
        };
        const readBox = (position: number) => {
            this.readAt(thread, movie, file, position, 16, bytes => {
                if (!bytes || bytes.length < 8 || this.movies.get(handle) !== movie) return finish(Errors.ERROR_MP4_INVALID_VALUE);
                try {
                    const header = readMp4BoxHeader(bytes);
                    if (!header.size || !Number.isSafeInteger(position + header.size)) return finish(Errors.ERROR_MP4_INVALID_VALUE);
                    if (header.type !== 'moov') return readBox(position + header.size);
                    const size = header.size - header.headerSize;
                    if (size > this.context.memoryManager.userPartition.size) return finish(Errors.ERROR_MP4_NO_MEMORY);
                    this.readAt(thread, movie, file, position + header.headerSize, size, metadata => {
                        if (metadata?.byteLength !== size || this.movies.get(handle) !== movie) return finish(Errors.ERROR_MP4_INVALID_VALUE);
                        try {
                            movie.video = readMp4AvcTracks(metadata);
                            finish(0);
                        } catch {
                            finish(Errors.ERROR_MP4_INVALID_VALUE);
                        }
                    });
                } catch {
                    finish(Errors.ERROR_MP4_INVALID_VALUE);
                }
            });
        };
        const caller = thread.state;
        readBox(0);
        return caller.throwEndCycles();
    }

    @nativeFunction(0x538C2057, 150)
    @I32 sceMp4Delete(@U32 handle: number) {
        return this.movies.delete(handle) ? 0 : Errors.ERROR_MP4_INVALID_VALUE;
    }

    @nativeFunction(0x7443AF1D, 150)
    @I32 sceMp4GetMovieInfo(@U32 handle: number, @PTR info: Stream | null) {
        const movie = this.movies.get(handle);
        if (!movie) return Errors.ERROR_MP4_INVALID_VALUE;
        if (info && info.available < 12) return Errors.ERROR_MP4_INVALID_VALUE;
        const duration = movie.video.reduce((maximum, track) => Math.max(maximum, this.duration(track)), 0);
        info?.writeUInt32(movie.video.length).writeUInt32(0).writeUInt32(duration);
        return 0;
    }

    @nativeFunction(0x5EB65F26, 150)
    @I32 sceMp4GetNumberOfSpecificTrack(@U32 handle: number, @I32 type: number) {
        const movie = this.movies.get(handle);
        return !movie ? Errors.ERROR_MP4_INVALID_VALUE : type === videoTrackType ? movie.video.length : 0;
    }

    @nativeFunction(0x7ADFD01C, 150)
    @I32 sceMp4RegistTrack(@U32 handle: number, @I32 type: number, @I32 index: number, @PTR callbacks: Stream | null,
                          @U32 trackAddress: number) {
        const movie = this.movies.get(handle);
        const video = type === videoTrackType ? movie?.video[index] : undefined;
        const file = callbacks ? this.readCallbacks(callbacks) : movie?.file;
        if (!movie || !video || !file || !this.context.memory.isValidAddress(trackAddress)) return Errors.ERROR_MP4_INVALID_VALUE;
        movie.tracks.set(trackAddress, {video, file, next: 0, sendHeaders: true});
        return 0;
    }

    @nativeFunction(0x6710FE77, 150)
    @I32 sceMp4UnregistTrack(@U32 handle: number, @U32 trackAddress: number) {
        const track = this.movies.get(handle)?.tracks;
        return track?.delete(trackAddress) ? 0 : Errors.ERROR_MP4_INVALID_VALUE;
    }

    @nativeFunction(0xBCA9389C, 150)
    @I32 sceMp4TrackSampleBufQueryMemSize(@I32 type: number, @I32 count: number, @I32 sampleSize: number, @I32 reserve: number,
                                       @I32 scratchSize: number) {
        const bytes = Math.max(count * sampleSize, reserve * 2) + count * 64 + scratchSize + 256;
        return type !== videoTrackType || count <= 0 || sampleSize <= 0 || reserve < 0 || scratchSize < 0 || bytes > 0x7fffffff
            ? Errors.ERROR_MP4_INVALID_VALUE : bytes;
    }

    @nativeFunction(0x9C8F4FC1, 150)
    @I32 sceMp4TrackSampleBufConstruct(@U32 handle: number, @U32 trackAddress: number, @U32 address: number, @I32 size: number,
                                       @I32 count: number, @I32 sampleSize: number, @I32 reserve: number, @I32 scratchSize: number) {
        const track = this.movies.get(handle)?.tracks.get(trackAddress);
        const required = this.sceMp4TrackSampleBufQueryMemSize(videoTrackType, count, sampleSize, reserve, scratchSize);
        if (!track || required > 0x7fffffff) return Errors.ERROR_MP4_INVALID_VALUE;
        const memory = this.context.memory;
        if (size < required || !memory.isValidAddress(address) || size > memory.availableAfterAddress(address)) return Errors.ERROR_MP4_NO_MEMORY;
        track.buffer = {count, maxSampleSize: sampleSize, capacity: Math.max(count * sampleSize, reserve * 2), used: 0, samples: []};
        track.reading = undefined;
        return 0;
    }

    @nativeFunction(0x01C76489, 150)
    @I32 sceMp4TrackSampleBufDestruct(@U32 handle: number, @U32 trackAddress: number) {
        const track = this.movies.get(handle)?.tracks.get(trackAddress);
        if (!track) return Errors.ERROR_MP4_INVALID_VALUE;
        track.buffer = undefined;
        track.reading = undefined;
        return 0;
    }

    @nativeFunction(0x0F0187D2, 150)
    @I32 sceMp4GetAvcTrackInfoData(@U32 handle: number, @U32 trackAddress: number, @PTR info: Stream | null) {
        const track = this.movies.get(handle)?.tracks.get(trackAddress);
        if (!track || !info || info.available < 12) return Errors.ERROR_MP4_INVALID_VALUE;
        info.writeUInt32(0).writeUInt32(this.duration(track.video)).writeUInt32(track.video.samples.length);
        return 0;
    }

    @nativeFunction(0x496E8A65, 150)
    @I32 sceMp4TrackSampleBufFlush(@U32 handle: number, @U32 trackAddress: number) {
        const track = this.movies.get(handle)?.tracks.get(trackAddress);
        if (!track?.buffer) return Errors.ERROR_MP4_INVALID_VALUE;
        track.buffer.samples.length = track.buffer.used = 0;
        track.reading = undefined;
        track.sendHeaders = true;
        return 0;
    }

    @nativeFunction(0xD8250B75, 150)
    @I32 sceMp4PutSampleNum(@U32 handle: number, @U32 trackAddress: number, @I32 index: number) {
        const track = this.movies.get(handle)?.tracks.get(trackAddress);
        if (!track || index < 0 || index >= track.video.samples.length) return Errors.ERROR_MP4_INVALID_SAMPLE_NUMBER;
        track.next = index;
        track.reading = undefined;
        track.sendHeaders = true;
        return 0;
    }

    @nativeFunction(0xF7C51EC1, 150)
    @I32 sceMp4GetSampleInfo(@U32 handle: number, @U32 trackAddress: number, @I32 index: number, @PTR info: Stream | null) {
        const track = this.movies.get(handle)?.tracks.get(trackAddress);
        if (!track || !info || info.available < 40 || (info.byteOffset & 3)) return Errors.ERROR_MP4_INVALID_VALUE;
        const sampleIndex = index === -1 ? track.next : index;
        const sample = track.video.samples[sampleIndex];
        if (!sample) return Errors.ERROR_MP4_INVALID_SAMPLE_NUMBER;
        if (sample.offset > 0xffffffff) return Errors.ERROR_MP4_INVALID_VALUE;
        this.writeSampleInfo(info, track.video, sample, sampleIndex);
        return 0;
    }

    private writeSampleInfo(info: Stream, track: Mp4AvcTrack, sample: Mp4AvcSample, sampleIndex: number) {
        info.writeUInt32(sampleIndex).writeUInt32(sample.size).writeUInt32(sample.offset).writeUInt32(0)
            .writeUInt32(mediaTicks(sample.duration, track)).writeUInt32(0);
        writeTimestamp(info, mediaTicks(sample.dts, track));
        writeTimestamp(info, mediaTicks(sample.pts, track));
    }

    @nativeFunction(0x74A1CA3E, 150)
    @I32 sceMp4SearchSyncSampleNum(@U32 handle: number, @U32 trackAddress: number, @I32 direction: number, @I32 index: number) {
        const track = this.movies.get(handle)?.tracks.get(trackAddress);
        if (!track || (direction !== 0 && direction !== 1)) return Errors.ERROR_MP4_INVALID_VALUE;
        const samples = track.video.samples;
        if (index < 0 || index >= samples.length) return Errors.ERROR_MP4_INVALID_SAMPLE_NUMBER;
        if (direction === 1) {
            for (let candidate = index; candidate < samples.length; candidate++) if (samples[candidate].sync) return candidate;
        } else {
            for (let candidate = index - 1; candidate >= 0; candidate--) if (samples[candidate].sync) return candidate;
        }
        return Errors.ERROR_MP4_INVALID_SAMPLE_NUMBER;
    }

    @nativeFunction(0x8754ECB8, 150)
    @I32 sceMp4TrackSampleBufAvailableSize(@U32 handle: number, @U32 trackAddress: number, @PTR samples: Stream | null,
                                           @PTR bytes: Stream | null) {
        const buffer = this.movies.get(handle)?.tracks.get(trackAddress)?.buffer;
        if (!buffer || (samples && samples.available < 4) || (bytes && bytes.available < 4)) return Errors.ERROR_MP4_INVALID_VALUE;
        samples?.writeInt32(buffer.count - buffer.samples.length);
        bytes?.writeInt32(buffer.capacity - buffer.used);
        return 0;
    }

    @nativeFunction(0x31BCD7E0, 150)
    @I32 sceMp4TrackSampleBufPut(@U32 handle: number, @U32 trackAddress: number, @I32 count: number, @THREAD thread: Thread) {
        const movie = this.movies.get(handle);
        const track = movie?.tracks.get(trackAddress);
        const buffer = track?.buffer;
        if (!movie || !track || !buffer || count < 0 || movie.reading || track.reading) return Errors.ERROR_MP4_INVALID_VALUE;
        if (thread.state.insideInterrupt) return Errors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        const request = track.reading = {};
        let added = 0;
        const fill = () => {
            const sample = track.video.samples[track.next];
            if (added === count || !sample || buffer.samples.length >= buffer.count ||
                sample.size > Math.min(buffer.maxSampleSize, buffer.capacity - buffer.used)) {
                track.reading = undefined;
                thread.state.V0 = added;
                return false;
            }
            this.readAt(thread, movie, track.file, sample.offset, sample.size, bytes => {
                if (track.reading !== request || this.movies.get(handle)?.tracks.get(trackAddress) !== track ||
                    bytes?.byteLength !== sample.size) {
                    if (track.reading === request) track.reading = undefined;
                    thread.state.V0 = added || Errors.ERROR_MP4_NO_MORE_DATA;
                    return;
                }
                buffer.samples.push({index: track.next, sample, bytes});
                buffer.used += bytes.length;
                track.next++;
                added++;
                fill();
            });
            return true;
        };
        const caller = thread.state;
        return fill() ? caller.throwEndCycles() : added;
    }

    @nativeFunction(0x131BDE57, 150)
    @I32 sceMp4InitAu(@U32 handle: number, @U32 address: number, @PTR au: Stream | null) {
        if (!this.movies.has(handle) || !au || au.available < 24 || (au.byteOffset & 3)) return Errors.ERROR_MP4_INVALID_VALUE;
        writeTimestamp(au, -1);
        writeTimestamp(au, -1);
        au.writeUInt32(address).writeUInt32(0);
        return 0;
    }

    @nativeFunction(0x503A3CBA, 150)
    @I32 sceMp4GetAvcAu(@U32 handle: number, @U32 trackAddress: number, @PTR au: Stream | null, @PTR info: Stream | null) {
        const track = this.movies.get(handle)?.tracks.get(trackAddress);
        const buffer = track?.buffer;
        if (!track || !buffer || !au || au.available < 24) return Errors.ERROR_MP4_INVALID_VALUE;
        const next = buffer.samples[0];
        if (!next) return Errors.ERROR_MP4_NO_MORE_DATA;
        if (info && (info.available < 40 || (info.byteOffset & 3) || next.sample.offset > 0xffffffff)) return Errors.ERROR_MP4_INVALID_VALUE;
        const address = au.sliceFrom(16).readUInt32();
        const memory = this.context.memory;
        const headers = track.sendHeaders ? track.video.parameterSets : undefined;
        let data: Uint8Array;
        try { data = readMp4AvcSample(next.bytes, track.video.nalLengthSize, headers); }
        catch { return Errors.ERROR_MP4_INVALID_VALUE; }
        if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < data.length) return Errors.ERROR_MP4_NO_MEMORY;
        memory.writeUint8Array(address, data);
        const output = au.slice();
        writeTimestamp(output, mediaTicks(next.sample.pts, track.video));
        writeTimestamp(output, mediaTicks(next.sample.dts, track.video));
        output.writeUInt32(address).writeUInt32(data.length);
        if (info) this.writeSampleInfo(info, track.video, next.sample, next.index ?? track.video.samples.indexOf(next.sample));
        buffer.used -= next.bytes.length;
        buffer.samples.shift();
        track.sendHeaders = false;
        return 0;
    }

    private readCallbacks(input: Stream | null) {
        if (!input || input.available < 16) return;
        const callbacks = input.slice();
        const argument = callbacks.readUInt32();
        callbacks.readUInt32(); // Tell is optional for absolute reads.
        const seek = callbacks.readUInt32(), read = callbacks.readUInt32();
        const memory = this.context.memory;
        if (seek && read && memory.isValidAddress(seek) && memory.isValidAddress(read)) return {argument, seek, read};
    }

    private readAt(thread: Thread, movie: Movie, file: FileCallbacks, position: number, length: number,
                   resolve: (bytes?: Uint8Array) => void) {
        const memory = this.context.memory;
        let bytes: Uint8Array;
        try { bytes = new Uint8Array(length); }
        catch { resolve(); return; }
        movie.reading = true;
        const finish = (result?: Uint8Array) => {
            movie.reading = false;
            resolve(result);
        };
        let offset = 0;
        const read = () => {
            if (offset === length) return finish(bytes);
            const count = Math.min(length - offset, movie.scratchSize);
            thread.beginCallback(file.read, [file.argument, movie.scratch, count], size => {
                if (size < 0 || size > count) return finish();
                if (!size) return finish(bytes.subarray(0, offset));
                bytes.set(memory.getPointerU8Array(movie.scratch, size), offset);
                offset += size;
                read();
            });
        };
        // The PSP aligns the signed 64-bit offset to the next even argument register pair.
        thread.beginCallback(file.seek, [file.argument, 0, position >>> 0, Math.floor(position / 0x100000000), 0], result => {
            if ((result >>> 0) !== (position >>> 0)) return finish();
            read();
        });
    }

    private duration(track: Mp4AvcTrack) {
        const last = track.samples[track.samples.length - 1];
        return last ? mediaTicks(last.dts + last.duration, track) : 0;
    }
}
