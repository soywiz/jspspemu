import {OpenH264Decoder} from '../core/openh264';
import {readGamePreview} from '../format/game_info';
import {PsmfProgramReader, PsmfVideoReader, readPsmfHeader} from '../format/psmf';
import {FileAsyncStream, Stream} from '../global/stream';
import {Atrac3Decoder, atrac3Mode} from '../me/atrac3/Atrac3Decoder';
import {CodecType} from '../me/atrac3plus/Atrac3plusConstants';
import {Atrac3plusDecoder} from '../me/atrac3plus/Atrac3plusDecoder';
import {Atrac3PlusUtil, AtracFileInfo} from '../me/atrac3plus/Atrac3PlusUtil';
import {GameLibrary} from './game_library';
import {ArtworkCache, artworkFilter} from './artwork_scaler';
import {menuAudio} from './menu_audio';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function playIcon(data: ArrayBuffer, row: HTMLElement, signal: AbortSignal) {
    const header = readPsmfHeader(data, data.byteLength);
    if (!header?.video.length) return;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    try {
        while (!signal.aborted) {
            const stream = new PsmfProgramReader(header.size, (offset, size) =>
                data.slice(header.offset + offset, header.offset + offset + size));
            const video = new PsmfVideoReader(stream, header.video[0].id);
            const decoder = await OpenH264Decoder.create();
            let shown = 0;
            try {
                let next = performance.now();
                while (!signal.aborted) {
                    const unit = await video.nextUnit();
                    if (signal.aborted) return;
                    const frame = unit ? decoder.decode(unit) : decoder.flush();
                    if (!frame) {
                        if (unit) continue;
                        break;
                    }
                    if (canvas.width !== frame.width || canvas.height !== frame.height) {
                        canvas.width = frame.width;
                        canvas.height = frame.height;
                    }
                    ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.rgba), frame.width, frame.height), 0, 0);
                    if (!canvas.isConnected) row.prepend(canvas);
                    shown++;
                    next = Math.max(performance.now(), next + 1001 / 30);
                    await wait(next - performance.now());
                }
            } finally { decoder.close(); }
            if (shown < 2) return;
        }
    } finally { canvas.remove(); }
}

async function playSound(data: ArrayBuffer, signal: AbortSignal) {
    const ctx = menuAudio();
    if (!ctx || ctx.state !== 'running') return;
    const info = new AtracFileInfo();
    const codec = Atrac3PlusUtil.analyzeRiffFile(Stream.fromArrayBuffer(data), 0, data.byteLength, info);
    const {atracBytesPerFrame: size, inputFileDataOffset: start, atracSampleRate: rate} = info;
    if (!start || !size || rate !== 44100 || info.inputDataSize > data.byteLength - start) return;
    const mode = atrac3Mode(info);
    const at3 = codec === CodecType.PSP_MODE_AT_3 && mode !== undefined ? new Atrac3Decoder(size, mode) : undefined;
    if (!at3 && codec !== CodecType.PSP_MODE_AT_3_PLUS) return;
    const plus = new Atrac3plusDecoder();
    if (!at3) plus.init(size, info.atracChannels, 2, 0);
    const samples = at3 ? 1024 : 2048;
    const frames = Math.floor(info.inputDataSize / size);
    if (!frames || frames * samples > 60 * rate) return;
    const audio = ctx.createBuffer(2, frames * samples, rate);
    const pcm = new Int16Array(samples * 2);
    const view = new DataView(pcm.buffer);
    const out = Stream.fromDataView(view);
    const bytes = new Uint8Array(data);
    const mem = {read8: (addr: number) => bytes[addr]};
    // Yield regularly so the user can move on while a long preview decodes.
    for (let i = 0; i < frames; i++) {
        if (signal.aborted) return;
        const pos = start + i * size;
        out.position = 0;
        if (at3) {
            if (at3.decode(bytes.subarray(pos, pos + size), view, 2)) return;
        } else if (plus.decode(mem, pos, size, out) <= 0) return;
        for (let ch = 0; ch < 2; ch++) {
            const target = audio.getChannelData(ch);
            for (let j = 0; j < samples; j++) target[i * samples + j] = pcm[2 * j + ch] / 32768;
        }
        if (i % 12 === 11) await wait(0);
    }
    if (signal.aborted) return;
    const track = ctx.createBufferSource();
    track.buffer = audio;
    track.loop = true;
    const fade = ctx.createGain();
    fade.gain.setValueAtTime(0, ctx.currentTime);
    fade.gain.linearRampToValueAtTime(.2, ctx.currentTime + .3);
    track.connect(fade).connect(ctx.destination);
    track.start();
    signal.addEventListener('abort', () => {
        fade.gain.cancelScheduledValues(ctx.currentTime);
        fade.gain.setTargetAtTime(0, ctx.currentTime, .02);
        track.stop(ctx.currentTime + .09);
    }, {once: true});
}

export function setupGamePreview(library: GameLibrary, launcher: HTMLElement) {
    const art = document.createElement('div');
    art.className = 'game-art';
    launcher.querySelector('.wallpaper')!.append(art);
    let active: HTMLElement | undefined;
    let token: AbortController | undefined;
    let last: {row: HTMLElement, media: Awaited<ReturnType<typeof readGamePreview>>, cache: ArtworkCache} | undefined;
    const motion = matchMedia('(prefers-reduced-motion: no-preference)');

    async function show(row: HTMLElement, signal: AbortSignal) {
        await wait(240);
        if (signal.aborted) return;
        const media = last?.row === row ? last.media :
            await readGamePreview(new FileAsyncStream(await library.open(row.title)));
        if (signal.aborted) return;
        const filter = artworkFilter();
        const cache = last?.row === row && last.cache.filter === filter ? last.cache : new ArtworkCache(filter);
        last = {row, media, cache};
        function enhance(image: HTMLImageElement, restore = false) {
            void cache.scale(image, signal).then(canvas => {
                if (!canvas || signal.aborted || !image.isConnected) return;
                image.replaceWith(canvas);
                if (restore) signal.addEventListener('abort', () => canvas.replaceWith(image), {once: true});
            }).catch(error => {
                if (!signal.aborted) console.warn('Using original game artwork', error);
            });
        }
        const icon = row.querySelector('img');
        if (icon) enhance(icon, true);
        for (const [layer, data] of [['background', media.background], ['overlay', media.overlay]] as const) {
            if (!data) continue;
            const image = new Image();
            image.className = layer;
            image.alt = '';
            const url = URL.createObjectURL(new Blob([data], {type: 'image/png'}));
            image.onload = () => {
                URL.revokeObjectURL(url);
                if (signal.aborted) return;
                if (layer === 'background') art.prepend(image);
                else art.append(image);
                enhance(image);
            };
            image.onerror = () => URL.revokeObjectURL(url);
            image.src = url;
        }
        if (media.video && motion.matches) void playIcon(media.video, row, signal).catch(() => {});
        if (media.sound) void playSound(media.sound, signal).catch(() => {});
    }
    function refresh() {
        const next = !document.hidden && !launcher.hidden && !document.querySelector('dialog:modal') ?
            launcher.querySelector<HTMLElement>('#games:not([hidden]) #installed-games .entry[data-selected]') ?? undefined : undefined;
        if (next === active) return;
        token?.abort();
        art.replaceChildren();
        if (!last?.row.isConnected) last = undefined;
        active = next;
        if (next) {
            token = new AbortController();
            // The title and static icon remain usable if any optional resource is missing.
            void show(next, token.signal).catch(() => {});
        }
    }
    const observer = new MutationObserver(refresh);
    observer.observe(launcher, {subtree: true, attributes: true, attributeFilter: ['hidden', 'data-selected']});
    observer.observe(document.getElementById('installed-games')!, {childList: true});
    for (const dialog of document.querySelectorAll('dialog')) observer.observe(dialog, {attributes: true, attributeFilter: ['open']});
    document.addEventListener('visibilitychange', refresh);
}
