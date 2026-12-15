import {PromiseFast} from '../../global/utils';
import {Vfs, VfsEntry} from './vfs';

export class TerminalVfs extends Vfs {
    constructor(private write: (text: string) => void) { super(); }

    openImmediate() { return new TerminalEntry(this.write); }

    async openPromiseAsync() { return this.openImmediate(); }
}

class TerminalEntry extends VfsEntry {
    private readonly decoder = new TextDecoder();

    constructor(private write: (text: string) => void) { super(); }

    readChunkAsync() { return PromiseFast.resolve(new ArrayBuffer(0)); }

    writeChunkAsync(_offset: number, data: ArrayBuffer) {
        this.write(this.decoder.decode(data, {stream: true}));
        return PromiseFast.resolve(data.byteLength);
    }

    close() {
        const tail = this.decoder.decode();
        if (tail) this.write(tail);
    }

    stat() {
        const epoch = new Date(0);
        return {size: 0, isDirectory: false, timeCreation: epoch, timeLastAccess: epoch, timeLastModification: epoch};
    }
}
