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

export interface Mp4AvcSample {
    readonly offset: number;
    readonly size: number;
    readonly dts: number;
    readonly pts: number;
    readonly duration: number;
    readonly sync: boolean;
}

export interface Mp4AvcTrack {
    readonly width: number;
    readonly height: number;
    readonly timescale: number;
    readonly nalLengthSize: number;
    readonly parameterSets: Uint8Array[];
    readonly samples: Mp4AvcSample[];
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

function readAvcTrack(media: Uint8Array): Mp4AvcTrack | undefined {
    const sampleTable = new Map(Array.from(boxes(box(box(media, 'minf'), 'stbl')), entry => [entry.type, entry.bytes]));
    const required = (name: string) => {
        const data = sampleTable.get(name);
        if (!data) throw new Error(`Missing MP4 sample table ${name}`);
        return data;
    };
    const description = Array.from(boxes(required('stsd').subarray(8))).find(entry => entry.type === 'avc1' || entry.type === 'avc3');
    if (!description) return;
    const descriptor = view(description.bytes);
    const config = parseAvcConfiguration(box(description.bytes.subarray(78), 'avcC'));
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
    const samples: Mp4AvcSample[] = [];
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
    return {timescale, width: descriptor.getUint16(24), height: descriptor.getUint16(26), ...config, samples};
}

export function readMp4AvcTracks(movie: Uint8Array) {
    const tracks: Mp4AvcTrack[] = [];
    for (const track of boxes(movie)) {
        if (track.type !== 'trak') continue;
        const media = box(track.bytes, 'mdia');
        if (view(box(media, 'hdlr')).getUint32(8) !== 0x76696465) continue; // vide
        const avc = readAvcTrack(media);
        if (avc) tracks.push(avc);
    }
    return tracks;
}

export function readMp4AvcSample(sample: Uint8Array, lengthSize: number, headers: readonly Uint8Array[] = []) {
    const units = [...headers];
    let bytes = headers.reduce((size, nal) => size + nal.byteLength + 4, 0);
    for (let position = 0; position < sample.byteLength;) {
        if (position + lengthSize > sample.byteLength) throw new RangeError('Truncated MP4 NAL size');
        let length = 0;
        for (let i = 0; i < lengthSize; i++) length = length * 256 + sample[position++];
        if (!length || position + length > sample.byteLength) throw new RangeError('Truncated MP4 NAL unit');
        const unit = sample.subarray(position, position + length);
        units.push(unit);
        bytes += unit.byteLength + 4;
        position += length;
    }
    const output = new Uint8Array(bytes);
    let position = 0;
    for (const unit of units) {
        output[position + 3] = 1;
        output.set(unit, position + 4);
        position += unit.byteLength + 4;
    }
    return output;
}
