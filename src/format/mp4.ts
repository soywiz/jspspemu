import {AAC_SAMPLE_RATES} from '../me/aac/aac-tables';

export interface Mp4Box {
    readonly type: string;
    readonly size: number;
    readonly headerSize: number;
}

export function readMp4BoxHeader(bytes: Uint8Array): Mp4Box {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const shortSize = view.getUint32(0);
    const headerSize = shortSize === 1 ? 16 : 8;
    if (bytes.byteLength < headerSize) throw new RangeError('Truncated MP4 box header');
    const size = shortSize === 1 ? Number(view.getBigUint64(8)) : shortSize;
    if (size && (!Number.isSafeInteger(size) || size < headerSize)) throw new RangeError('Invalid MP4 box size');
    return {type: String.fromCharCode(...bytes.subarray(4, 8)), size, headerSize};
}

function* boxes(bytes: Uint8Array) {
    for (let position = 0; position < bytes.byteLength;) {
        const header = readMp4BoxHeader(bytes.subarray(position));
        const end = header.size ? position + header.size : bytes.byteLength;
        if (end > bytes.byteLength) throw new RangeError('Truncated MP4 box');
        yield {type: header.type, bytes: bytes.subarray(position + header.headerSize, end)};
        position = end;
    }
}

function box(bytes: Uint8Array, name: string) {
    for (const child of boxes(bytes)) if (child.type === name) return child.bytes;
    throw new Error(`Missing MP4 box ${name}`);
}

function view(bytes: Uint8Array) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function table(data: Uint8Array, stride: number) {
    const fields = view(data);
    const count = fields.getUint32(4);
    if (count > Math.floor((data.byteLength - 8) / stride)) throw new RangeError('Truncated MP4 sample table');
    return {fields, count};
}

export interface Mp4Sample {
    readonly offset: number;
    readonly size: number;
    readonly dts: number;
    readonly pts: number;
    readonly duration: number;
    readonly sync: boolean;
}

export interface Mp4Track {
    readonly timescale: number;
    readonly samples: Mp4Sample[];
}

export interface Mp4AvcTrack extends Mp4Track {
    readonly width: number;
    readonly height: number;
    readonly nalLengthSize: number;
    readonly parameterSets: Uint8Array[];
}

export interface Mp4AacTrack extends Mp4Track {
    readonly sampleRate: number;
    readonly channels: number;
}

function parseAvcConfiguration(data: Uint8Array) {
    const fields = view(data);
    if (fields.getUint8(0) !== 1) throw new Error('Unsupported AVC configuration');
    const nalLengthSize = (fields.getUint8(4) & 3) + 1;
    const parameterSets: Uint8Array[] = [];
    let position = 6;
    const readSets = (count: number) => {
        for (let i = 0; i < count; i++) {
            const length = fields.getUint16(position);
            position += 2;
            if (!length || position + length > data.byteLength) throw new RangeError('Truncated MP4 AVC parameter set');
            parameterSets.push(data.subarray(position, position + length));
            position += length;
        }
    };
    readSets(fields.getUint8(5) & 31);
    readSets(fields.getUint8(position++));
    return {nalLengthSize, parameterSets};
}

function expandSampleTimes(data: Uint8Array, sampleCount: number, signed = false) {
    const {fields, count} = table(data, 8);
    const values: number[] = [];
    for (let i = 0; i < count; i++) {
        const offset = 8 + i * 8;
        const size = fields.getUint32(offset);
        const value = signed ? fields.getInt32(offset + 4) : fields.getUint32(offset + 4);
        if (size > sampleCount - values.length) throw new RangeError('Invalid MP4 sample timing count');
        for (let j = 0; j < size; j++) values.push(value);
    }
    if (values.length !== sampleCount) throw new RangeError('Incomplete MP4 sample timing');
    return values;
}

function readTrackTimeline(media: Uint8Array, sampleTable: Map<string, Uint8Array>): Mp4Track {
    const required = (name: string) => {
        const data = sampleTable.get(name);
        if (!data) throw new Error(`Missing MP4 sample table ${name}`);
        return data;
    };
    const mediaHeader = view(box(media, 'mdhd'));
    const timescale = mediaHeader.getUint32(mediaHeader.getUint8(0) === 1 ? 20 : 12);
    if (!timescale) throw new RangeError('Invalid MP4 timescale');

    const sizes = view(required('stsz'));
    const uniformSize = sizes.getUint32(4);
    const sampleCount = sizes.getUint32(8);
    if (!uniformSize && sampleCount > Math.floor((sizes.byteLength - 12) / 4)) throw new RangeError('Truncated MP4 sample sizes');
    const duration = expandSampleTimes(required('stts'), sampleCount);
    const composition = sampleTable.get('ctts');
    const offsets = composition ? expandSampleTimes(composition, sampleCount, composition[0] === 1) : undefined;
    const syncSamples = sampleTable.get('stss');
    const sync = new Set<number>();
    if (syncSamples) {
        const rows = table(syncSamples, 4);
        for (let i = 0; i < rows.count; i++) sync.add(rows.fields.getUint32(8 + i * 4));
    }

    const wideChunks = sampleTable.has('co64');
    const chunkSize = wideChunks ? 8 : 4;
    const chunks = table(required(wideChunks ? 'co64' : 'stco'), chunkSize);
    const layout = table(required('stsc'), 12);
    const samples: Mp4Sample[] = [];
    if (sampleCount && (!chunks.count || !layout.count || layout.fields.getUint32(8) !== 1)) throw new RangeError('Missing MP4 sample chunks');
    let entry = 0, dts = 0;
    for (let chunk = 1; chunk <= chunks.count; chunk++) {
        while (entry + 1 < layout.count && layout.fields.getUint32(8 + (entry + 1) * 12) <= chunk) entry++;
        const inChunk = layout.fields.getUint32(12 + entry * 12);
        if (!inChunk || inChunk > sampleCount - samples.length) throw new RangeError('Invalid MP4 samples per chunk');
        const position = 8 + (chunk - 1) * chunkSize;
        let offset = wideChunks ? Number(chunks.fields.getBigUint64(position)) : chunks.fields.getUint32(position);
        for (let i = 0; i < inChunk; i++) {
            const index = samples.length;
            const size = uniformSize || sizes.getUint32(12 + index * 4);
            if (!size || !Number.isSafeInteger(offset + size)) throw new RangeError('Invalid MP4 sample offset');
            samples.push({offset, size, dts, pts: dts + (offsets?.[index] ?? 0), duration: duration[index],
                sync: !syncSamples || sync.has(index + 1)});
            dts += duration[index];
            offset += size;
        }
    }
    if (samples.length !== sampleCount) throw new RangeError('Incomplete MP4 sample chunks');
    return {timescale, samples};
}

function readAvcTrack(media: Uint8Array, table: Map<string, Uint8Array>, descriptions: Iterable<{type: string; bytes: Uint8Array}>) {
    for (const {type, bytes} of descriptions) {
        if (type !== 'avc1' && type !== 'avc3') continue;
        const fields = view(bytes);
        return {...readTrackTimeline(media, table), width: fields.getUint16(24), height: fields.getUint16(26),
            ...parseAvcConfiguration(box(bytes.subarray(78), 'avcC'))};
    }
}

function readDescriptor(bytes: Uint8Array, offset: number, tag: number) {
    if (bytes[offset++] !== tag) throw new RangeError('Unexpected MP4 descriptor');
    let length = 0;
    for (let count = 0; count < 4 && offset < bytes.length; count++) {
        const part = bytes[offset++];
        length = length * 128 + (part & 127);
        if (part & 128) continue;
        if (offset + length <= bytes.length) return bytes.subarray(offset, offset + length);
        break;
    }
    throw new RangeError('Truncated MP4 descriptor');
}

function readAacConfiguration(bytes: Uint8Array) {
    const version = view(bytes).getUint16(8);
    if (version > 1) return;
    const es = readDescriptor(box(bytes.subarray(version ? 44 : 28), 'esds'), 4, 3);
    const flags = es[2];
    let offset = 3 + ((flags & 0x80) ? 2 : 0);
    if (flags & 0x40) offset += 1 + es[offset];
    if (flags & 0x20) offset += 2;
    const decoder = readDescriptor(es, offset, 4);
    if (decoder[0] !== 0x40 && decoder[0] !== 0x67) return;
    const config = readDescriptor(decoder, 13, 5);
    if (config.length < 2 || (config[0] >> 3) !== 2) return;
    const sampleRate = AAC_SAMPLE_RATES[((config[0] & 7) << 1) | (config[1] >> 7)];
    const channels = (config[1] >> 3) & 15;
    if (sampleRate && (channels === 1 || channels === 2)) return {sampleRate, channels};
}

function readAacTrack(media: Uint8Array, table: Map<string, Uint8Array>, descriptions: Iterable<{type: string; bytes: Uint8Array}>) {
    for (const {type, bytes} of descriptions) {
        if (type !== 'mp4a') continue;
        const config = readAacConfiguration(bytes);
        if (config) return {...readTrackTimeline(media, table), ...config};
    }
}

function countPspMovieMetadata(userData: Uint8Array) {
    if (userData.byteLength < 16) return 0;
    const uuid = view(userData);
    // Sony USMT UUID. The track-level form contains end-of-track markers.
    if (uuid.getUint32(0) !== 0x55534d54 || uuid.getUint32(4) !== 0x21d24fce ||
        uuid.getUint32(8) !== 0xbb88695c || uuid.getUint32(12) !== 0xfac9c740) return 0;

    let count = 0;
    try {
        for (const {type, bytes} of boxes(userData.subarray(16))) {
            if (type !== 'MTDT' || bytes.byteLength < 2) continue;
            const records = view(bytes);
            const declared = records.getUint16(0);
            let position = 2;
            for (let index = 0; index < declared && position + 10 <= bytes.byteLength; index++) {
                const length = records.getUint16(position);
                if (length < 10 || length > bytes.byteLength - position) break;
                count++;
                position += length;
            }
        }
    } catch (error) {
        // A truncated optional metadata box should leave the tracks usable.
        if (!(error instanceof RangeError)) throw error;
    }
    return count;
}

export function readMp4Tracks(movie: Uint8Array) {
    const video: Mp4AvcTrack[] = [], audio: Mp4AacTrack[] = [];
    let metadataCount = 0;
    for (const track of boxes(movie)) {
        if (track.type === 'uuid') metadataCount += countPspMovieMetadata(track.bytes);
        if (track.type !== 'trak') continue;
        const media = box(track.bytes, 'mdia');
        const handler = view(box(media, 'hdlr')).getUint32(8);
        const isVideo = handler === 0x76696465;
        if (!isVideo && handler !== 0x736f756e) continue;
        try {
            const table = new Map(Array.from(boxes(box(box(media, 'minf'), 'stbl')), entry => [entry.type, entry.bytes]));
            const description = table.get('stsd');
            if (!description) throw new RangeError('Missing MP4 sample descriptions');
            if (isVideo) {
                const avc = readAvcTrack(media, table, boxes(description.subarray(8)));
                if (avc) video.push(avc);
            } else {
                const aac = readAacTrack(media, table, boxes(description.subarray(8)));
                if (aac) audio.push(aac);
            }
        } catch (error) {
            if (isVideo) throw error;
        }
    }
    return {video, audio, metadataCount};
}

function* mp4AvcUnits(sample: Uint8Array, lengthSize: number) {
    if (!Number.isInteger(lengthSize) || lengthSize < 1 || lengthSize > 4) throw new RangeError('Invalid MP4 NAL length field');
    for (let position = 0; position < sample.byteLength;) {
        if (position + lengthSize > sample.byteLength) throw new RangeError('Truncated MP4 NAL size');
        let length = 0;
        for (let i = 0; i < lengthSize; i++) length = length * 256 + sample[position++];
        if (!length || position + length > sample.byteLength) throw new RangeError('Truncated MP4 NAL unit');
        yield sample.subarray(position, position + length);
        position += length;
    }
}

export function readMp4AvcSample(sample: Uint8Array, lengthSize: number, headers: readonly Uint8Array[] = []) {
    let bytes = headers.reduce((size, nal) => size + nal.byteLength + 4, 0);
    for (const unit of mp4AvcUnits(sample, lengthSize)) bytes += unit.byteLength + 4;
    const output = new Uint8Array(bytes);
    let position = 0;
    const append = (unit: Uint8Array) => {
        output[position + 3] = 1;
        output.set(unit, position + 4);
        position += unit.byteLength + 4;
    };
    for (const unit of headers) append(unit);
    for (const unit of mp4AvcUnits(sample, lengthSize)) append(unit);
    return output;
}
