import {AsyncStream, Stream} from '../global/stream';
import {Chd} from './chd';
import {Cso} from './cso';
import {detectFormatAsync} from './format';
import {Iso} from './iso';
import {Pbp, PbpNames} from './pbp';
import {Psf} from './psf';
import {Zip} from './zip';

export interface GameInfo {
    title?: string;
    icon?: ArrayBuffer;
}

const maxSfo = 256 * 1024;
const maxIcon = 1024 * 1024;

export async function readGameExecutionInfo(source: AsyncStream): Promise<{extendedRam: boolean; discId?: string}> {
    try {
        const params = await (await resources(source))?.(PbpNames.ParamSfo, maxSfo);
        if (!params) return {extendedRam: false};
        const fields = Psf.fromStream(Stream.fromArrayBuffer(params)).entriesByName;
        const discId = typeof fields.DISC_ID === 'string' ? fields.DISC_ID : undefined;
        // The PS3 HD edition of Monster Hunter Portable 3rd omits MEMSIZE.
        return {discId, extendedRam: fields.MEMSIZE === 1 || discId === 'NPJB40001'};
    } catch {
        // Leave format and read errors to the regular loader.
        return {extendedRam: false};
    }
}

// Choose the layout before allocating partitions or sharing memory with the GE.
export async function requiresExtendedRam(source: AsyncStream) {
    return (await readGameExecutionInfo(source)).extendedRam;
}

function png(image?: ArrayBuffer) {
    if (!image || image.byteLength < 24) return;
    const header = new DataView(image);
    const width = header.getUint32(16), height = header.getUint32(20);
    if (header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a &&
        width && width <= 1024 && height && height <= 1024) return image;
}

export async function readGameInfo(source: AsyncStream): Promise<GameInfo> {
    const read = await resources(source);
    if (!read) return {};
    const params = await read(PbpNames.ParamSfo, maxSfo);
    const info: GameInfo = {icon: png(await read(PbpNames.Icon0Png, maxIcon))};
    if (params) {
        try {
            const title = Psf.fromStream(Stream.fromArrayBuffer(params)).entriesByName.TITLE;
            if (typeof title === 'string' && title.trim()) info.title = title.trim();
        } catch { /* An invalid SFO should not hide a valid icon. */ }
    }
    return info;
}

// Read optional media only after settling on a game. Keep it out of the
// small IndexedDB metadata record used to populate the entire library.
export async function readGamePreview(source: AsyncStream) {
    const read = await resources(source);
    const part = async (name: string, limit: number) => {
        try { return await read?.(name, limit); } catch { return undefined; }
    };
    return {
        background: png(await part(PbpNames.Pic1Png, maxIcon)),
        overlay: png(await part(PbpNames.Pic0Png, maxIcon)),
        video: await part(PbpNames.Icon1Pmf, 2 * 1024 * 1024),
        sound: await part(PbpNames.Snd0At3, 1024 * 1024),
    };
}

async function resources(source: AsyncStream) {
    const format = await detectFormatAsync(source);
    if (format === 'pbp') return Pbp.openResources(source);
    if (format === 'zip') {
        const zip = await Zip.fromStreamAsync(source);
        // ZIP entries decompress in full even for a short read.
        if (!zip.has('/EBOOT.PBP')) return;
        const entry = zip.get('/EBOOT.PBP');
        return entry.size <= 16 * 1024 * 1024 ? Pbp.openResources(entry) : undefined;
    }
    if (format !== 'iso' && format !== 'chd' && format !== 'ciso') return;
    const disc = format === 'chd' ? await Chd.fromStreamAsync(source) :
        format === 'ciso' ? await Cso.fromStreamAsync(source) : source;
    // Enumerate the root and PSP_GAME only. Full boot indexes the rest of the disc.
    const iso = await Iso.fromStreamAsync(disc, path => path === 'PSP_GAME');
    const pbp = iso.find('EBOOT.PBP');
    if (!iso.find('PSP_GAME/PARAM.SFO') && pbp && !pbp.isDirectory) return Pbp.openResources(pbp);
    return (path: string, limit: number) => {
        const node = iso.find('PSP_GAME/' + path.toUpperCase());
        if (node && !node.isDirectory && node.size && node.size <= limit) return node.readChunkAsync(0, node.size);
    };
}
