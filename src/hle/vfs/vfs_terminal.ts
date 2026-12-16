import {PromiseFast} from '../../global/utils';
import {registerStateTypes} from '../../global/state_callback';
import {Vfs, VfsEntry} from './vfs';

export class TerminalVfs extends Vfs {
    constructor(private write: (text: string) => void) { super(); }

    openImmediate() { return new TerminalEntry(this.write); }

    async openPromiseAsync() { return this.openImmediate(); }
}

const decoder = new TextDecoder('utf-8', {ignoreBOM: true});

function completeUtf8Length(bytes: Uint8Array) {
    let start = bytes.length - 1;
    while (start >= 0 && (bytes[start] & 0xc0) === 0x80) start--;
    if (start < 0) return bytes.length;
    const first = bytes[start];
    const width = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 1;
    if (bytes.length - start >= width) return bytes.length;
    const second = bytes[start + 1];
    if (second !== undefined && ((first === 0xe0 && second < 0xa0) || (first === 0xed && second >= 0xa0) ||
        (first === 0xf0 && second < 0x90) || (first === 0xf4 && second >= 0x90))) return bytes.length;
    return start;
}

class TerminalEntry extends VfsEntry {
    private pending = new Uint8Array(0);
    private firstText = true;

    constructor(private write: (text: string) => void) { super(); }

    readChunkAsync() { return PromiseFast.resolve(new ArrayBuffer(0)); }

    writeChunkAsync(_offset: number, data: ArrayBuffer) {
        const bytes = new Uint8Array(this.pending.length + data.byteLength);
        bytes.set(this.pending);
        bytes.set(new Uint8Array(data), this.pending.length);
        const complete = completeUtf8Length(bytes);
        this.pending = bytes.slice(complete);
        this.emit(bytes.subarray(0, complete));
        return PromiseFast.resolve(data.byteLength);
    }

    close() {
        if (this.pending.length) this.emit(this.pending);
        this.pending = new Uint8Array(0);
        this.firstText = true;
    }

    private emit(bytes: Uint8Array) {
        let text = decoder.decode(bytes);
        if (this.firstText && text.length) {
            this.firstText = false;
            if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
        }
        this.write(text);
    }

    stat() {
        const epoch = new Date(0);
        return {size: 0, isDirectory: false, timeCreation: epoch, timeLastAccess: epoch, timeLastModification: epoch};
    }
}

registerStateTypes('hle.vfs', {TerminalEntry});
