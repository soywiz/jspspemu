import {assert, describe, it} from '../@microtest';
import {DropboxSaves, indexPath, SaveUploads, type Transfer} from '../../src/ui/dropbox_saves';
import {serveSaveMirror, workerSaveMirror} from '../../src/emu/save_mirror_port';
import {memoryStickDirectories, StorageVfs, type StorageRecord, type SaveMirror} from '../../src/hle/vfs/vfs_storage';

const dir = 'PSP/SAVEDATA/TEST00001';
const slot = 'PSP/SAVESTATES/TEST00001-slot-2.state';
const file = dir + '/DATA.BIN';
const data = (...bytes: number[]) => new Uint8Array(bytes).buffer;
const record = (name: string, ...bytes: number[]): StorageRecord => ({
    name, directory: name === dir, content: new Uint8Array(bytes), date: new Date(1470000000000), exists: true
});

function mount() {
    const files = new Map([record(dir), record(file, 15, 7), record(slot, 3)].map(r => [r.name, r]));
    const reads: string[] = [], writes: string[] = [];
    const remote: SaveMirror = {
        async list() { return Array.from(files.values(), ({content, ...rest}) => ({...rest, size: content.length})); },
        async read(key) { reads.push(key); return files.get(key); },
        async replace(added, removed) {
            for (const key of removed) { writes.push('-' + key); files.delete(key); }
            for (const r of added) { writes.push(r.name); files.set(r.name, r); }
        }
    };
    return {card: new StorageVfs('test', memoryStickDirectories, remote), files, reads, writes};
}

describe('Cloud Memory Stick', () => {
    it('finds remote slots and lists save directories before downloading the requested file', async () => {
        const {card, reads, writes} = mount();
        assert.equal((await card.filterExistingPaths([slot])).size, 1);
        assert.equal((await card.browseAsync('PSP/SAVESTATES'))[0].size, 1);
        const folder = await card.openDirectoryAsync(dir);
        assert.equal((await folder.enumerateAsync())[0].size, 2);
        folder.close();
        assert.equal((await card.getStatAsync(file)).size, 2);
        assert.equal(reads.length + writes.length, 0);
        assert.equal(new Uint8Array(await card.readAllAsync(file.toLowerCase())).join(','), '15,7');
        assert.equal(reads.join(','), file);
    });

    it('sends only modified saves and never reads the old slot when replacing it in full', async () => {
        const {card, reads, files, writes} = mount();
        await card.writeAllAsync('PSP/GAME/Test.pbp', data(99));
        await card.replaceFilesAsync([{path: slot, data: data(31)}]);
        assert.equal(reads.length, 0);
        assert.equal(writes.join(','), slot);
        assert.equal(files.get(slot)!.content[0], 31);
        await card.writeAllAsync(dir + '/ICON0.PNG', data(42));
        assert.equal(files.get(dir + '/ICON0.PNG')!.content[0], 42);
        assert.equal(writes.length, 2);
        await card.renameAsync(file, dir + '/OLD.BIN');
        assert.equal(files.has(file), false);
        assert.equal(files.get(dir + '/OLD.BIN')!.content[0], 15);
        await card.rmdirAsync(dir, true);
        assert.equal(files.size, 1);
    });
});

function dropbox() {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    const downloads: string[] = [], uploads: string[] = [];
    let rev: string | null = null, version = 0;
    const transfer: Transfer = async (path, body, previous) => {
        if (body) {
            if (path === indexPath) {
                if (previous !== rev) throw new Error('conflict');
                rev = String(++version);
            }
            uploads.push(path);
            files.set(path, body);
            return new Response(JSON.stringify({rev}));
        }
        downloads.push(path);
        if (!files.has(path)) {
            return new Response(JSON.stringify({error: {'.tag': 'path', path: {'.tag': 'not_found'}}}), {status: 409});
        }
        return new Response(files.get(path), {headers: {'Dropbox-API-Result': JSON.stringify({rev})}});
    };
    return {files, downloads, uploads, transfer, open: () => new DropboxSaves(transfer)};
}

describe('Background save uploads', () => {
    function connected(remote: DropboxSaves) {
        const owner = 'test-owner';
        let queued = 0;
        const mirror: SaveMirror = {
            list: () => uploads.list(), read: key => remote.read(key),
            uploadOwner: async () => owner, queued: () => queued++,
            async replace() { throw new Error('Sent file bytes back across the worker port'); },
        };
        const card = new StorageVfs('test', memoryStickDirectories, mirror);
        const db = card['database']();
        const uploads = new SaveUploads(owner, db, remote);
        return {owner, db, card, uploads, mirror, notifications: () => queued};
    }

    it('can read, overwrite and delete a slot while the first upload is stalled', async () => {
        const cloud = dropbox();
        await cloud.open().replace([record(slot, 3)], []);
        let release!: () => void, started!: () => void;
        const stalled = new Promise<void>(resolve => release = resolve);
        const uploading = new Promise<void>(resolve => started = resolve);
        const {card, db, owner, uploads} = connected(new DropboxSaves(async (path, body, rev) => {
            if (body && path !== indexPath) { started(); await stalled; }
            return cloud.transfer(path, body, rev);
        }));
        await card.replaceFilesAsync([{path: slot, data: data(4)}]);
        const task = uploads.flush();
        await uploading;
        try {
            assert.equal(new Uint8Array(await card.readAllAsync(slot))[0], 4);
            await card.replaceFilesAsync([{path: slot, data: data(5)}]);
            assert.equal(new Uint8Array(await card.readAllAsync(slot))[0], 5);
            await card.deleteAsync(slot);
            assert.equal((await card.filterExistingPaths([slot])).size, 0);
            assert.equal((await (await db).pendingAsync(owner)).length, 1);
        } finally { release(); }
        await task;
        assert.equal((await cloud.open().list()).length, 0);
        assert.equal((await (await db).pendingAsync(owner)).length, 0);
    });

    it('resumes a failed batch for the original account only and never queues installed games', async () => {
        const cloud = dropbox();
        const {card, db, owner, uploads} = connected(new DropboxSaves(async (path, body, rev) => {
            if (body) throw new Error('offline');
            return cloud.transfer(path, body, rev);
        }));
        await card.writeAllAsync('PSP/GAME/Test.pbp', data(9));
        await card.mkdirAsync(dir);
        await card.replaceFilesAsync([{path: slot, data: data(1)}, {path: file, data: data(7)}]);
        await assert.catchExceptionAsync(() => uploads.flush());
        await new SaveUploads('another-user', db, cloud.open()).flush();
        assert.equal(cloud.uploads.length, 0);
        const storage = await db;
        const old = await storage.pendingAsync(owner);
        assert.equal(old.length, 3);
        await card.replaceFilesAsync([{path: slot, data: data(2)}]);
        const first = old.find(entry => entry.key === slot)!;
        assert.equal(await storage.getAsync(slot, first.stamp), undefined);
        await storage.acknowledgeAsync([first]);
        assert.equal((await storage.pendingAsync(owner)).length, 3);
        await new SaveUploads(owner, db, cloud.open()).flush();
        assert.equal((await cloud.open().read(slot))!.content[0], 2);
        assert.equal((await cloud.open().read(file))!.content[0], 7);
        assert.equal((await cloud.open().list()).length, 3);
        assert.equal(cloud.uploads.filter(p => p === indexPath).length, 1);
    });

    it('does not upload a signed-out overwrite or replace a newer remote state on restart', async () => {
        const cloud = dropbox();
        const {card, owner, db} = connected(cloud.open());
        await card.replaceFilesAsync([{path: slot, data: data(1)}]);
        const newer = {...record(slot, 4), date: new Date(Date.now() + 60000)};
        await cloud.open().replace([newer], []);
        const retry = new SaveUploads(owner, db, cloud.open());
        await assert.catchExceptionAsync(() => retry.flush());
        assert.equal((await retry.list()).length, 0);
        const storage = await db;
        await storage.replaceAsync([[slot, record(slot, 8)]], []);
        await retry.flush();
        assert.equal((await cloud.open().read(slot))!.content[0], 4);
        assert.equal((await storage.pendingAsync(owner)).length, 0);
    });

    it('notifies the page of a committed worker write without copying its data', async () => {
        const {mirror, notifications} = connected(dropbox().open());
        const {port1, port2} = new MessageChannel();
        try {
            serveSaveMirror(port1, mirror);
            const worker = workerSaveMirror(port2);
            const card = new StorageVfs('test-worker', memoryStickDirectories, worker);
            await card.replaceFilesAsync([{path: slot, data: data(7)}]);
            await worker.list();
            assert.equal(notifications(), 1);
            assert.equal((await (await card['database']()).pendingAsync('test-owner')).length, 1);
        } finally {
            port1.close();
            port2.close();
        }
    });
});

describe('Dropbox saves', () => {
    it('shares blocks, preserves remote-only files and commits each multi-file change once', async () => {
        const {open, uploads, downloads} = dropbox();
        const first = open();
        await first.replace([record(dir), record(file, 8), record(slot, 8), record('PSP/GAME/Game.iso', 1)], []);
        assert.equal(uploads.length, 2);
        assert.equal(uploads[1], indexPath);
        const second = open();
        assert.equal((await second.list()).length, 3);
        assert.equal(downloads.join(','), [indexPath, indexPath].join(','));
        await second.replace([record(file, 4)], []);
        assert.equal(uploads.length, 4);
        assert.equal((await second.read(slot))!.content[0], 8);
        await second.replace([], [file, dir]);
        const remaining = await open().list();
        assert.equal(remaining.length, 1);
        assert.equal(remaining[0].name, slot);
    });

    it('rejects stale commits and damaged blocks without changing the last good index', async () => {
        const {open, files} = dropbox();
        const left = open(), right = open();
        await Promise.all([left.list(), right.list()]);
        await left.replace([record(slot, 1)], []);
        const previous = files.get(indexPath);
        assert.equal((await assert.catchExceptionAsync(() => right.replace([record(slot, 2)], []))).message, 'conflict');
        assert.equal(files.get(indexPath), previous);
        const block = JSON.parse(new TextDecoder().decode(previous)).files[0].blocks[0];
        files.set(block, new Uint8Array([9]));
        await assert.catchExceptionAsync(() => open().read(slot));
    });

    it('keeps the CPU worker on the same save paths and preserves its buffers', async () => {
        const {open} = dropbox();
        const {port1, port2} = new MessageChannel();
        try {
            serveSaveMirror(port1, open());
            const saves = workerSaveMirror(port2);
            const bytes = record(slot, 7);
            await saves.replace([bytes], []);
            assert.equal(bytes.content.length, 1);
            assert.equal((await saves.list())[0].size, 1);
            assert.equal((await saves.read(slot))!.content[0], 7);
        } finally {
            port1.close();
            port2.close();
        }
    });
});
