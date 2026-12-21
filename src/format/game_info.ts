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

type Source = Pick<AsyncStream, 'size' | 'readChunkAsync'>;
const maxSfo = 256 * 1024;
const maxIcon = 1024 * 1024;

function metadata(params?: ArrayBuffer, image?: ArrayBuffer): GameInfo {
    const info: GameInfo = {};
    if (params) {
        try {
            const title = Psf.fromStream(Stream.fromArrayBuffer(params)).entriesByName.TITLE;
            if (typeof title === 'string' && title.trim()) info.title = title.trim();
        } catch { /* An invalid SFO should not hide a valid icon. */ }
    }
    if (image && image.byteLength >= 24) {
        const png = new DataView(image);
        if (png.getUint32(0) === 0x89504e47 && png.getUint32(4) === 0x0d0a1a0a &&
            png.getUint32(16) <= 1024 && png.getUint32(20) <= 1024) info.icon = image;
    }
    return info;
}

async function packageInfo(source: Source) {
    const read = await Pbp.openResources(source);
    return metadata(await read(PbpNames.ParamSfo, maxSfo), await read(PbpNames.Icon0Png, maxIcon));
}

export async function readGameInfo(source: AsyncStream): Promise<GameInfo> {
    const format = await detectFormatAsync(source);
    if (format === 'pbp') return packageInfo(source);
    if (format === 'zip') {
        const zip = await Zip.fromStreamAsync(source);
        // ZIP entries decompress in full even for a short read.
        if (!zip.has('/EBOOT.PBP')) return {};
        const entry = zip.get('/EBOOT.PBP');
        return entry.size <= 16 * 1024 * 1024 ? packageInfo(entry) : {};
    }
    if (format !== 'iso' && format !== 'chd' && format !== 'ciso') return {};
    const disc = format === 'chd' ? await Chd.fromStreamAsync(source) :
        format === 'ciso' ? await Cso.fromStreamAsync(source) : source;
    // Enumerate the root and PSP_GAME only. Full boot indexes the rest of the disc.
    const iso = await Iso.fromStreamAsync(disc, path => path === 'PSP_GAME');
    const read = (path: string, limit: number) => {
        const node = iso.find('PSP_GAME/' + path);
        if (node && !node.isDirectory && node.size && node.size <= limit) return node.readChunkAsync(0, node.size);
    };
    const pbp = iso.find('EBOOT.PBP');
    if (!iso.find('PSP_GAME/PARAM.SFO') && pbp && !pbp.isDirectory) return packageInfo(pbp);
    return metadata(await read('PARAM.SFO', maxSfo), await read('ICON0.PNG', maxIcon));
}
