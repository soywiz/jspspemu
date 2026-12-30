import {assert, describe, it} from '../@microtest';
import {DropboxSaves, SaveUploads, type DropboxDirectoryStore, type Transfer} from '../../src/ui/dropbox_saves';
import {DropboxSession, type SessionStore} from '../../src/ui/dropbox_session';
import {serveSaveMirror, workerSaveMirror} from '../../src/emu/save_mirror_port';
import {FileOpenFlags} from '../../src/hle/vfs/vfs';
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

describe('Dropbox session', () => {
    function profile(lifetime = 3600) {
        let saved: Awaited<ReturnType<SessionStore>>, refreshes = 0;
        const store: SessionStore = async update => {
            if (update) saved = update(saved);
            return saved && {...saved};
        };
        const reopen = async (renew = async () => Response.json({access_token: 'fresh', expires_in: 3600})) => {
            const session = new DropboxSession(store, async args => {
                if (args.grant_type === 'authorization_code') {
                    assert.equal(args.code_verifier, 'verifier');
                    return Response.json({account_id: 'owner', access_token: 'first', refresh_token: 'grant', expires_in: lifetime});
                }
                assert.equal(args.grant_type, 'refresh_token');
                assert.equal(args.refresh_token, 'grant');
                refreshes++;
                return renew();
            });
            await session.restore();
            return session;
        };
        return {reopen, login: async () => assert.ok(await (await reopen()).connect('code', 'verifier', 'https://localhost/')),
            refreshes: () => refreshes};
    }

    it('reopens the connected account and keeps an explicit logout across restarts', async () => {
        const device = profile();
        await device.login();
        const reopened = await device.reopen();
        assert.equal(reopened.account, 'owner');
        assert.equal(await (await reopened.send(async token => new Response(token))).text(), 'first');
        assert.equal(device.refreshes(), 0);
        await reopened.logout();
        assert.equal((await device.reopen()).account, undefined);
    });

    it('renews an expired token once for simultaneous reads and persists the result', async () => {
        const device = profile(5);
        await device.login();
        const reopened = await device.reopen();
        const read = async (token: string) => { assert.equal(token, 'fresh'); return new Response(); };
        await Promise.all([reopened.send(read), reopened.send(read)]);
        await (await device.reopen()).send(read);
        assert.equal(device.refreshes(), 1);
    });

    it('retries a rejected access token once even when the device clock predicts it is valid', async () => {
        const device = profile();
        await device.login();
        const tokens: string[] = [];
        const result = await (await device.reopen()).send(async token => {
            tokens.push(token);
            return new Response(null, {status: 401});
        });
        assert.equal(result.status, 401);
        assert.equal(tokens.join(','), 'first,fresh');
        assert.equal(device.refreshes(), 1);
    });

    it('preserves the account offline and forgets a revoked refresh grant', async () => {
        const device = profile(5);
        await device.login();
        const send = async () => new Response();
        const offline = await device.reopen(async () => { throw new Error('offline'); });
        await assert.catchExceptionAsync(() => offline.send(send));
        assert.equal(offline.account, 'owner');
        const revoked = await device.reopen(async () => Response.json({error: 'invalid_grant'}, {status: 400}));
        assert.equal(revoked.account, 'owner');
        await assert.catchExceptionAsync(() => revoked.send(send));
        assert.equal(revoked.account, undefined);
        assert.equal((await device.reopen()).account, undefined);
    });

    it('never restores a logged-out account from a delayed refresh in another window', async () => {
        const device = profile(5);
        await device.login();
        let finish!: (response: Response) => void;
        const delayed = await device.reopen(() => new Promise(resolve => { finish = resolve; }));
        const pending = delayed.send(async () => new Response());
        await (await device.reopen()).logout();
        finish(Response.json({access_token: 'late', expires_in: 3600}));
        await assert.catchExceptionAsync(() => pending);
        assert.equal((await device.reopen()).account, undefined);
    });
});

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
    const files = new Map<string, Uint8Array>();
    const metadata = new Map<string, any>();
    const downloads: string[] = [], uploads: string[] = [], lists: string[] = [];
    let version = 0;
    const cursors = new Map<string, Map<string, any>>();
    const page = (entries: any[]) => {
        const cursor = String(cursors.size);
        cursors.set(cursor, new Map(metadata));
        return Response.json({entries, has_more: false, cursor});
    };
    const transfer: Transfer = async (method, args, body) => {
        const path = String(args.path);
        const existing = metadata.get(path);
        const missing = () => Response.json({error: {'.tag': 'path', path: {'.tag': 'not_found'}}}, {status: 409});
        const clash = () => Response.json({error: {'.tag': 'path', path: {'.tag': 'conflict'}}}, {status: 409});
        if (method === 'list_folder') {
            lists.push(path);
            if (path.length > 0 && !existing) return missing();
            return page([...metadata.values()].filter(e => e.path_display.startsWith(path + '/') &&
                (args.recursive || !e.path_display.slice(path.length + 1).includes('/'))));
        }
        if (method === 'list_folder/continue') {
            const previous = cursors.get(String(args.cursor));
            if (!previous) return Response.json({error: {'.tag': 'reset'}}, {status: 409});
            return page([...Array.from(previous.keys()).filter(path => !metadata.has(path))
                .map(path => ({'.tag': 'deleted', path_lower: path.toLowerCase()})),
                ...[...metadata.values()].filter(entry => previous.get(entry.path_display) !== entry)]);
        }
        if (method === 'get_metadata') return existing ? Response.json(existing) : missing();
        if (method === 'create_folder_v2') {
            if (existing) return clash();
            metadata.set(path, {'.tag': 'folder', path_display: path});
            return Response.json({});
        }
        if (method === 'delete_v2') {
            if (!existing) return missing();
            if (args.parent_rev !== existing.rev) return clash();
            files.delete(path);
            metadata.delete(path);
            return Response.json({});
        }
        if (method === 'upload') {
            if (existing ? (args.mode as any).update !== existing.rev : args.mode !== 'add') return clash();
            if (!metadata.has(path.slice(0, path.lastIndexOf('/')))) throw new Error('Missing Dropbox parent');
            uploads.push(path);
            files.set(path, body!);
            metadata.set(path, {'.tag': 'file', rev: String(++version), path_display: path, size: body!.length,
                client_modified: args.client_modified});
            return Response.json(metadata.get(path));
        }
        if (method !== 'download') throw new Error(method);
        downloads.push(path);
        if (!files.has(path)) return missing();
        return new Response(files.get(path)!.slice(), {headers: {'Dropbox-API-Result': JSON.stringify(existing)}});
    };
    return {files, metadata, lists, downloads, uploads, transfer, open: () => new DropboxSaves(transfer)};
}

describe('Background save uploads', () => {
    function connected(remote: DropboxSaves) {
        const owner = 'test-owner';
        let queued = 0;
        const mirror: SaveMirror = {
            list: (folder, recursive) => remote.list(folder, recursive), read: key => remote.read(key),
            uploadOwner: async () => owner, queued: () => queued++,
            async replace() { throw new Error('Sent file bytes back across the worker port'); },
        };
        const card = new StorageVfs('test', memoryStickDirectories, mirror);
        const db = card['database']();
        const uploads = new SaveUploads(owner, db, remote);
        return {owner, db, card, uploads, mirror, notifications: () => queued};
    }

    it('keeps a connected empty stick separate from local saves and removes staging bytes after upload', async () => {
        const cloud = dropbox();
        const {owner, db, card, uploads} = connected(cloud.open());
        const storage = await db;
        const other = dir + '/OLD.BIN';
        await storage.replaceAsync([[dir, record(dir)], [file, record(file, 1)], [other, record(other, 2)], [slot, record(slot, 3)]], []);
        await card.writeAllAsync('PSP/GAME/Test.pbp', data(8));
        assert.equal((await card.browseAsync('PSP/SAVEDATA')).length, 0);
        assert.equal((await card.filterExistingPaths([slot, file])).size, 0);
        assert.equal(new Uint8Array(await card.readAllAsync('PSP/GAME/Test.pbp'))[0], 8);
        await card.mkdirAsync(dir);
        await card.writeAllAsync(file, data(7));
        assert.equal((await storage.getAsync(file)).content[0], 1);
        assert.equal((await card.browseAsync(dir)).length, 1);
        assert.equal(new Uint8Array(await card.readAllAsync(file))[0], 7);
        const pending = (await storage.pendingAsync(owner)).find(c => c.key === file)!;
        await uploads.flush();
        assert.equal((await storage.pendingAsync(owner)).length, 0);
        assert.equal(await storage.getAsync(file, pending), undefined);
        const downloads = cloud.downloads.length;
        assert.equal(new Uint8Array(await card.readAllAsync(file))[0], 7);
        assert.equal(cloud.downloads.length, downloads + 1);
        await card.deleteAsync(file);
        await uploads.flush();
        assert.equal((await card.filterExistingPaths([file, other])).size, 0);
        assert.equal((await storage.getAsync(file)).content[0], 1);
    });

    it('stages a complete state without waiting for Dropbox and does not cache open files during enumeration', async () => {
        const cloud = dropbox();
        const {card, db, uploads} = connected(cloud.open());
        await card.replaceFilesAsync([{path: slot, data: data(7)}]);
        assert.equal(cloud.lists.length, 0);
        await uploads.flush();
        const handle = await card.openAsync(slot, FileOpenFlags.Read, 0);
        const folder = await card.openDirectoryAsync('PSP/SAVESTATES');
        try {
            assert.equal((await folder.enumerateAsync()).length, 1);
            assert.equal((await (await db).keysAsync()).length, 0);
        } finally {
            folder.close();
            handle.close();
        }
    });

    it('stages the first slot in a new game folder without waiting for Dropbox', async () => {
        const cloud = dropbox();
        const phone = connected(cloud.open()), desktop = connected(cloud.open());
        const path = 'PSP/SAVESTATES/TEST00001/TEST00001-abc-javascript-slot-2.state';
        await phone.card.replaceFilesAsync([{path, data: data(9)}]);
        assert.equal(cloud.lists.length + cloud.downloads.length + cloud.uploads.length, 0);
        assert.equal(new Uint8Array(await phone.card.readAllAsync(path))[0], 9);
        assert.equal(cloud.lists.length, 0);
        await phone.uploads.flush();
        assert.equal(cloud.uploads.join(), '/' + path);
        assert.ok(cloud.metadata.has('/PSP/SAVESTATES/TEST00001'));
        assert.equal((await desktop.card.filterExistingPaths([path])).size, 1);
        assert.equal(new Uint8Array(await desktop.card.readAllAsync(path))[0], 9);
    });

    it('follows hand-made folders and moves outside the standard save directories without uploading games', async () => {
        const cloud = dropbox();
        const {card, uploads, db} = connected(cloud.open());
        const folder = 'PSP/Personal', name = folder + '/Héroe.DAT';
        const external = (path: string, directory: boolean) => {
            cloud.metadata.set('/' + path, {'.tag': directory ? 'folder' : 'file', path_display: '/' + path,
                size: 2, client_modified: new Date(1470000000000), rev: directory ? undefined : 'a'});
            if (!directory) cloud.files.set('/' + path, new Uint8Array([34, 3]));
        };
        external('PSP', true);
        external(folder, true);
        external(name, false);
        external('Notas', true);
        external('Notas/Readme.txt', false);
        external('jspspemu-memory-stick.json', false);
        external('jspspemu-' + '0'.repeat(64) + '.bin', false);
        assert.equal((await card.browseAsync('')).map(entry => entry.name).sort().join(','), 'Notas,PSP');
        assert.ok((await card.browseAsync('PSP')).some(entry => entry.name === 'Personal'));
        assert.equal((await card.browseAsync(folder))[0].name, 'Héroe.DAT');
        assert.equal(cloud.lists.join(','), ',/PSP,/PSP/Personal');
        assert.equal(new Uint8Array(await card.readAllAsync(name))[0], 34);
        cloud.files.delete('/' + name);
        cloud.metadata.delete('/' + name);
        external('Notas/Héroe.DAT', false);
        assert.equal((await card.browseAsync(folder)).length, 0);
        assert.equal((await card.browseAsync('Notas')).length, 2);
        await card.writeAllAsync('Notas/new.dat', data(9));
        await card.writeAllAsync('PSP/GAME/Game.pbp', data(3));
        await card.mkdirAsync('ISO');
        await card.writeAllAsync('ISO/Game.iso', data(2));
        await uploads.flush();
        assert.equal(cloud.uploads.join(','), '/Notas/new.dat');
        assert.equal(cloud.files.get('/Notas/new.dat')![0], 9);
        assert.equal(await (await db).getAsync('Notas/new.dat'), undefined);
        await card.renameAsync('Notas/new.dat', 'PSP/Personal/renamed.dat');
        await uploads.flush();
        assert.equal(cloud.files.has('/Notas/new.dat'), false);
        assert.equal(cloud.files.get('/PSP/Personal/renamed.dat')![0], 9);
        await card.deleteAsync('PSP/Personal/renamed.dat');
        await uploads.flush();
        assert.equal(cloud.files.has('/PSP/Personal/renamed.dat'), false);
        assert.equal(cloud.files.has('/Notas/Héroe.DAT'), true);
    });

    it('does not use an unrelated local file if the remote file cannot be read', async () => {
        const cloud = dropbox();
        await cloud.open().replace([record(dir), record(file, 7)], []);
        const {card, db, mirror} = connected(cloud.open());
        await (await db).replaceAsync([[file, record(file, 1)]], []);
        mirror.read = async () => undefined;
        await assert.catchExceptionAsync(() => card.readAllAsync(file));
    });

    it('keeps offline writes to the same slot independent across accounts', async () => {
        const left = dropbox(), right = dropbox();
        const {owner, db, card, uploads, mirror} = connected(left.open());
        const second = new SaveUploads('second', db, right.open());
        await card.replaceFilesAsync([{path: slot, data: data(7)}]);
        mirror.uploadOwner = async () => second.owner;
        mirror.list = (folder, recursive) => second.remote.list(folder, recursive);
        mirror.read = key => second.remote.read(key);
        assert.equal((await card.filterExistingPaths([slot])).size, 0);
        await card.replaceFilesAsync([{path: slot, data: data(9)}]);
        await second.flush();
        assert.equal((await (await db).pendingAsync(owner)).length, 1);
        await uploads.flush();
        assert.equal((await left.open().read(slot))!.content[0], 7);
        assert.equal((await right.open().read(slot))!.content[0], 9);
        assert.equal((await (await db).keysAsync()).length, 0);
    });

    it('discovers a save published after launch and a replacement of an already synced slot', async () => {
        const cloud = dropbox();
        const phone = connected(cloud.open()), desktop = connected(cloud.open());
        assert.equal((await desktop.card.filterExistingPaths([slot])).size, 0);
        await phone.card.replaceFilesAsync([{path: slot, data: data(7)}]);
        await phone.uploads.flush();
        assert.equal((await desktop.card.filterExistingPaths([slot])).size, 1);
        assert.equal(new Uint8Array(await desktop.card.readAllAsync(slot))[0], 7);
        await desktop.card.replaceFilesAsync([{path: slot, data: data(9)}]);
        await desktop.uploads.flush();
        assert.equal(new Uint8Array(await phone.card.readAllAsync(slot))[0], 9);
        await phone.card.replaceFilesAsync([{path: slot, data: data(11)}]);
        assert.equal(new Uint8Array(await phone.card.readAllAsync(slot))[0], 11);
    });

    it('refreshes game saves and merges unrelated device writes without replacing newer data', async () => {
        const cloud = dropbox();
        const phone = connected(cloud.open()), desktop = connected(cloud.open());
        await desktop.card.browseAsync("PSP/SAVEDATA");
        await phone.card.mkdirAsync(dir);
        await phone.card.replaceFilesAsync([{path: file, data: data(7)}]);
        await phone.uploads.flush();
        await desktop.card.replaceFilesAsync([{path: slot, data: data(9)}]);
        await desktop.uploads.flush();
        assert.equal(new Uint8Array(await phone.card.readAllAsync(slot))[0], 9);
        assert.equal(new Uint8Array(await desktop.card.readAllAsync(file))[0], 7);
    });

    it('keeps the entire game save readable locally until Dropbox accepts its SFO', async () => {
        const cloud = dropbox();
        const {card, db, owner, uploads} = connected(new DropboxSaves(async (method, args, body) => {
            if (method === 'upload' && args.path === '/' + dir + '/PARAM.SFO') throw new Error('offline');
            return cloud.transfer(method, args, body);
        }));
        const save = (byte: number) => card.writeDirectoryAsync(dir, [
            {name: 'DATA.BIN', data: data(byte)}, {name: 'PARAM.SFO', data: data(byte + 1)}
        ]);
        await save(1);
        await assert.catchExceptionAsync(() => uploads.flush());
        assert.equal(cloud.uploads.join(), '/' + file);
        assert.ok((await card.getStatAsync(dir)).isDirectory);
        assert.equal(new Uint8Array(await card.readAllAsync(file))[0], 1);
        assert.equal(cloud.downloads.length + cloud.lists.length, 0);
        await save(3);
        await new SaveUploads(owner, db, cloud.open()).flush();
        assert.equal((await (await db).pendingAsync(owner)).length, 0);
        assert.equal(cloud.files.get('/' + file)![0], 3);
        assert.equal(cloud.files.get('/' + dir + '/PARAM.SFO')![0], 4);
    });

    it('can read, overwrite and delete a slot while the first upload is stalled', async () => {
        const cloud = dropbox();
        await cloud.open().replace([record(slot, 3)], []);
        let release!: () => void, started!: () => void;
        const stalled = new Promise<void>(resolve => release = resolve);
        const uploading = new Promise<void>(resolve => started = resolve);
        const {card, db, owner, uploads} = connected(new DropboxSaves(async (method, args, body) => {
            if (body) { started(); await stalled; }
            return cloud.transfer(method, args, body);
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
        assert.equal((await cloud.open().list('PSP', true))!.length, 0);
        assert.equal((await (await db).pendingAsync(owner)).length, 0);
    });

    it('resumes a failed batch for the original account only and never queues installed games', async () => {
        const cloud = dropbox();
        const {card, db, owner, uploads} = connected(new DropboxSaves(async (method, args, body) => {
            if (body) throw new Error('offline');
            return cloud.transfer(method, args, body);
        }));
        await card.writeAllAsync('PSP/GAME/Test.pbp', data(9));
        await card.mkdirAsync(dir);
        await card.replaceFilesAsync([{path: slot, data: data(1)}, {path: file, data: data(7)}]);
        await assert.catchExceptionAsync(() => uploads.flush());
        await new SaveUploads('another-user', db, cloud.open()).flush();
        assert.equal(cloud.uploads.length, 0);
        const storage = await db;
        const old = await storage.pendingAsync(owner);
        assert.ok(cloud.metadata.has('/' + dir));
        assert.equal(old.length, 2);
        await card.replaceFilesAsync([{path: slot, data: data(2)}]);
        const first = old.find(entry => entry.key === slot)!;
        assert.equal(await storage.getAsync(slot, first), undefined);
        await storage.acknowledgeAsync([first]);
        assert.equal((await storage.pendingAsync(owner)).length, 2);
        await new SaveUploads(owner, db, cloud.open()).flush();
        assert.equal((await cloud.open().read(slot))!.content[0], 2);
        assert.equal((await cloud.open().read(file))!.content[0], 7);
        assert.equal((await cloud.open().list('PSP', true))!.length, 3);
        assert.equal(cloud.uploads.sort().join(','), ['/' + file, '/' + slot].sort().join(','));
    });

    it('does not upload a signed-out overwrite or replace a newer remote state on restart', async () => {
        const cloud = dropbox();
        const {card, owner, db} = connected(cloud.open());
        await card.replaceFilesAsync([{path: slot, data: data(1)}]);
        const newer = {...record(slot, 4), date: new Date(Date.now() + 60000)};
        await cloud.open().replace([newer], []);
        const retry = new SaveUploads(owner, db, cloud.open());
        await assert.catchExceptionAsync(() => retry.flush());
        assert.equal(new Uint8Array(await card.readAllAsync(slot))[0], 1);
        const storage = await db;
        await storage.replaceAsync([[slot, record(slot, 8)]], []);
        await assert.catchExceptionAsync(() => retry.flush());
        assert.equal((await cloud.open().read(slot))!.content[0], 4);
        assert.equal((await storage.getAsync(slot)).content[0], 8);
        assert.equal((await storage.pendingAsync(owner)).length, 1);
    });

    it('notifies the page of a committed worker write without copying its data', async () => {
        const {mirror, notifications} = connected(dropbox().open());
        const {port1, port2} = new MessageChannel();
        try {
            serveSaveMirror(port1, mirror);
            const worker = workerSaveMirror(port2);
            const card = new StorageVfs('test-worker', memoryStickDirectories, worker);
            await card.replaceFilesAsync([{path: slot, data: data(7)}]);
            await worker.list('PSP/SAVESTATES');
            assert.equal(notifications(), 1);
            assert.equal((await (await card['database']()).pendingAsync('test-owner')).length, 1);
        } finally {
            port1.close();
            port2.close();
        }
    });
});

describe('Dropbox saves', () => {
    it('serves a sequential game directory scan over the worker port from one paginated Dropbox tree', async () => {
        const cloud = dropbox();
        const folders = Array.from({length: 96}, (_, index) => 'PSP/SAVEDATA/TEST' + String(index).padStart(5, '0'));
        const saveRoot = '/PSP/SAVEDATA';
        cloud.metadata.set('/PSP', {'.tag': 'folder', path_display: '/PSP'});
        cloud.metadata.set(saveRoot, {'.tag': 'folder', path_display: saveRoot});
        cloud.metadata.set('/MUSIC', {'.tag': 'folder', path_display: '/MUSIC'});
        cloud.metadata.set('/MUSIC/WIPEOUT', {'.tag': 'folder', path_display: '/MUSIC/WIPEOUT'});
        cloud.metadata.set('/MUSIC/WIPEOUT/PLAYLIST.TXT', {'.tag': 'file', path_display: '/MUSIC/WIPEOUT/PLAYLIST.TXT',
            client_modified: '2026-01-01T00:00:00Z', size: 10});
        for (const [index, folder] of folders.entries()) {
            cloud.metadata.set('/' + folder, {'.tag': 'folder', path_display: '/' + folder});
            if (index % 2 === 0) {
                const name = '/' + folder + '/PARAM.SFO';
                cloud.metadata.set(name, {'.tag': 'file', path_display: name, client_modified: '2026-01-01T00:00:00Z', size: 12});
            }
        }
        let continuations = 0;
        const remote = new DropboxSaves(async (method, args, bytes) => {
            if (method === 'list_folder' && args.path === '' && args.recursive) {
                assert.equal(args.include_deleted, true);
                cloud.lists.push('ROOT');
                const entries = Array.from(cloud.metadata.values());
                return Response.json({entries: entries.slice(0, 40), has_more: true, cursor: 'savepage'});
            }
            if (method === 'list_folder/continue') {
                assert.equal(args.cursor, 'savepage');
                continuations++;
                const entries = Array.from(cloud.metadata.values());
                return Response.json({entries: entries.slice(40), has_more: false, cursor: 'root-complete'});
            }
            return cloud.transfer(method, args, bytes);
        });
        const {port1, port2} = new MessageChannel();
        try {
            serveSaveMirror(port1, {list: remote.mountedListing(), read: key => remote.read(key), replace: async () => {}});
            const card = new StorageVfs('test-paged-save-tree', memoryStickDirectories, workerSaveMirror(port2));
            const root = await card.openDirectoryAsync('PSP/SAVEDATA');
            assert.equal((await root.enumerateAsync()).length, folders.length);
            root.close();
            for (const [index, folder] of folders.entries()) {
                const entry = await card.openDirectoryAsync(folder.toLowerCase());
                assert.equal((await entry.enumerateAsync()).length, index % 2 === 0 ? 1 : 0);
                entry.close();
            }
            const music = await card.openDirectoryAsync('MUSIC/WIPEOUT');
            assert.equal((await music.enumerateAsync())[0].size, 10);
            music.close();
            assert.equal(cloud.lists.join(','), 'ROOT');
            assert.equal(continuations, 1);
            assert.equal(cloud.downloads.length, 0);
        } finally {
            port1.close();
            port2.close();
        }
    });

    it('updates local writes without polling and refreshes the tree once the minute expires', async () => {
        const cloud = dropbox();
        let now = 0, continuations = 0;
        const remote = new DropboxSaves((method, args, bytes) => {
            if (method === 'list_folder/continue') continuations++;
            return cloud.transfer(method, args, bytes);
        }, undefined, () => now);
        const list = remote.mountedListing();
        assert.equal(await list(dir), undefined);
        await remote.write(dir, record(dir));
        assert.equal((await list(dir.toLowerCase()))?.length, 0);

        await remote.write(file, record(file, 8));
        assert.equal((await list(dir))![0].size, 1);
        await remote.write(file, undefined);
        assert.equal((await list(dir))?.length, 0);

        await cloud.open().write(file, record(file, 9));
        assert.equal((await remote.mountedListing()(dir))?.length, 0);
        await cloud.open().write(slot, record(slot, 3));
        now = 59_999;
        await remote.refreshDirectory();
        assert.equal(await list('PSP/SAVESTATES'), undefined);
        assert.equal(continuations, 0);

        now = 60_000;
        // A running game's directory scan must stay local when the minute expires.
        assert.equal(await list('PSP/SAVESTATES'), undefined);
        assert.equal(continuations, 0);
        await Promise.all([remote.refreshDirectory(), remote.mountedListing()('PSP/SAVESTATES')]);
        assert.equal(continuations, 1);
        assert.equal((await list(dir))![0].name, file);
        assert.equal((await list('PSP/SAVESTATES'))![0].size, 1);
        await cloud.open().write(slot, record(slot, 3, 4));
        await remote.refreshDirectory();
        assert.equal((await list('PSP/SAVESTATES'))![0].size, 1);
        assert.equal(continuations, 1);
        now = 120_000;
        await remote.refreshDirectory();
        assert.equal((await list('PSP/SAVESTATES'))![0].size, 2);
        assert.equal(continuations, 2);
        assert.equal(cloud.lists.length, 1);
    });

    it('checks for changes on mount even before the game opens a directory', async () => {
        const cloud = dropbox();
        let now = 0, continuations = 0;
        const remote = new DropboxSaves((method, args, bytes) => {
            if (method === 'list_folder/continue') continuations++;
            return cloud.transfer(method, args, bytes);
        }, undefined, () => now);
        await remote.mountedListing()(dir);
        now = 60_000;
        const game = remote.mountedListing();
        const secondGame = remote.mountedListing();
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(continuations, 1);
        await Promise.all([game(dir), secondGame(dir)]);
        assert.equal(continuations, 1);
        assert.equal(cloud.lists.length, 1);
    });

    it('reuses a fresh persisted tree and confirmed writes when the game page reopens', async () => {
        const cloud = dropbox();
        await cloud.open().write(file, record(file, 1));
        let cached: Awaited<ReturnType<DropboxDirectoryStore['load']>>;
        const store: DropboxDirectoryStore = {
            async load() { return structuredClone(cached); },
            async save(state) { cached = structuredClone(state); },
        };
        let now = 0, emptyDelta = false;
        const calls: string[] = [];
        const open = () => new DropboxSaves((method, args, bytes) => {
            calls.push(method);
            if (emptyDelta && method === 'list_folder/continue') {
                return Promise.resolve(Response.json({entries: [], has_more: false, cursor: args.cursor}));
            }
            return cloud.transfer(method, args, bytes);
        }, store, () => now);
        assert.equal((await open().mountedListing()(dir))![0].size, 1);
        assert.equal(calls.splice(0).join(), 'list_folder');

        now = 10_000;
        // The upload queue can run before the first mount on a reopened page.
        await open().write(file, record(file, 2, 3));
        assert.equal(calls.splice(0).join(), 'upload');
        const other = cloud.open();
        await other.write(file, record(file, 4, 5, 6));
        now = 59_999;
        const reopened = open();
        const list = reopened.mountedListing();
        assert.equal((await list(dir))![0].size, 2);
        assert.equal(calls.length, 0);

        now = 60_000;
        await Promise.all([reopened.refreshDirectory(), list(dir), list('')]);
        assert.equal((await list(dir))![0].size, 3);
        assert.equal(calls.splice(0).join(), 'list_folder/continue');
        now = 60_001;
        assert.equal((await open().mountedListing()(dir))![0].size, 3);
        assert.equal(calls.length, 0);

        now = 120_000;
        emptyDelta = true;
        await open().refreshDirectory();
        assert.equal(calls.splice(0).join(), 'list_folder/continue');
        now = 120_001;
        assert.equal((await open().mountedListing()(dir))![0].size, 3);
        assert.equal(calls.length, 0);
    });

    it('serves the cached tree and throttles a failed delta across game and page reopens', async () => {
        const cloud = dropbox();
        const other = cloud.open();
        await other.write(file, record(file, 1));
        let cached: Awaited<ReturnType<DropboxDirectoryStore['load']>>;
        const store: DropboxDirectoryStore = {
            async load() { return structuredClone(cached); },
            async save(state) { cached = structuredClone(state); },
        };
        let now = 0, unavailable = false;
        const calls: string[] = [];
        const open = () => new DropboxSaves((method, args, bytes) => {
            calls.push(method);
            if (unavailable && method === 'list_folder/continue') return Promise.resolve(new Response(null, {status: 503}));
            return cloud.transfer(method, args, bytes);
        }, store, () => now);
        const remote = open();
        assert.equal((await remote.mountedListing()(dir))![0].size, 1);
        assert.equal(calls.splice(0).join(), 'list_folder');
        await other.write(file, record(file, 2, 3));

        now = 60_000;
        unavailable = true;
        let error: unknown;
        const list = remote.mountedListing(cause => { error = cause; });
        assert.equal((await list(dir))![0].size, 1);
        assert.ok(error instanceof Error);
        assert.equal(calls.splice(0).join(), 'list_folder/continue');

        now = 119_999;
        unavailable = false;
        assert.equal((await remote.mountedListing()(dir))![0].size, 1);
        const reopened = open();
        assert.equal((await reopened.mountedListing()(dir))![0].size, 1);
        assert.equal(calls.length, 0);

        now = 120_000;
        assert.equal((await reopened.mountedListing()(dir))![0].size, 2);
        assert.equal(calls.splice(0).join(), 'list_folder/continue');
    });

    it('waits a minute before retrying the first recursive listing, even after reopening', async () => {
        const cloud = dropbox();
        await cloud.open().write(file, record(file, 1));
        let cached: Awaited<ReturnType<DropboxDirectoryStore['load']>>;
        const store: DropboxDirectoryStore = {
            async load() { return structuredClone(cached); },
            async save(state) { cached = structuredClone(state); },
        };
        let now = 0, unavailable = true;
        const calls: string[] = [];
        const open = () => new DropboxSaves((method, args, bytes) => {
            calls.push(method);
            if (unavailable) return Promise.resolve(new Response(null, {status: 503}));
            return cloud.transfer(method, args, bytes);
        }, store, () => now);
        const first = open();
        assert.equal(await first.mountedListing()(dir), undefined);
        assert.equal(calls.splice(0).join(), 'list_folder');

        now = 59_999;
        unavailable = false;
        assert.equal(await first.mountedListing()(dir), undefined);
        assert.equal(await open().mountedListing()(dir), undefined);
        assert.equal(calls.length, 0);

        now = 60_000;
        assert.equal((await open().mountedListing()(dir))![0].size, 1);
        assert.equal(calls.splice(0).join(), 'list_folder');
        assert.equal((await open().mountedListing()(dir))![0].size, 1);
        assert.equal(calls.length, 0);
    });

    it('reopens the cursor cache, applies paginated moves and deletions, and rebuilds on reset', async () => {
        const folder = (path_display: string) => ({'.tag': 'folder', path_display});
        const savedFile = (path_display: string) => ({'.tag': 'file', path_display, size: 12, client_modified: '2026-01-01T00:00:00Z'});
        const deleted = (path_lower: string) => ({'.tag': 'deleted', path_lower});
        const pages = new Map<string, Response>([
            ['', Response.json({entries: [folder('/MUSIC/OLD'), savedFile('/MUSIC/OLD/ITEM.TXT'), savedFile('/REMOVED.TXT'),
                savedFile('/ISO/LOCAL.ISO'), folder('/MUSIC/REPLACED'), savedFile('/MUSIC/REPLACED/CHILD.TXT')], has_more: false, cursor: 'first'})],
            ['first', Response.json({entries: [deleted('/music/old'), deleted('/removed.txt'), savedFile('/MUSIC/NEW/ITEM.TXT')],
                has_more: true, cursor: 'more'})],
            ['more', Response.json({entries: [folder('/MUSIC/NEW'), savedFile('/MUSIC/REPLACED')], has_more: false, cursor: 'complete'})],
            ['complete', Response.json({entries: [], has_more: false, cursor: 'empty'})],
            ['empty', Response.json({error: {'.tag': 'reset'}}, {status: 409})],
        ]);
        const calls: string[] = [];
        const transfer: Transfer = async (method, args) => {
            assert.ok(method === 'list_folder' || method === 'list_folder/continue');
            const key = String(method === 'list_folder' ? args.path : args.cursor);
            calls.push(key || 'ROOT');
            const response = pages.get(key);
            assert.ok(response, 'Unexpected Dropbox directory request for ' + key);
            return response!.clone();
        };
        let cached: Awaited<ReturnType<DropboxDirectoryStore['load']>>;
        const store: DropboxDirectoryStore = {
            async load() { return structuredClone(cached); },
            async save(state) { cached = structuredClone(state); },
        };
        const first = new DropboxSaves(transfer, store).mountedListing();
        assert.equal((await first('music/old'))![0].name, 'MUSIC/OLD/ITEM.TXT');
        assert.equal(await first('iso'), undefined);
        delete cached!.checkedAt; // The index saved by an earlier release has only entries and a cursor.

        let now = 0;
        const reopened = new DropboxSaves(transfer, store, () => now);
        const list = reopened.mountedListing();
        const [moved, missing, root] = await Promise.all([list('music/new'), list('music/old'), list('', true)]);
        assert.equal(moved![0].name, 'MUSIC/NEW/ITEM.TXT');
        assert.equal(missing, undefined);
        assert.equal(root!.some(entry => entry.name === 'REMOVED.TXT' || entry.name === 'MUSIC/REPLACED/CHILD.TXT'), false);
        assert.equal(root!.find(entry => entry.name === 'MUSIC/REPLACED')!.directory, false);
        now = 60_000;
        await reopened.refreshDirectory();
        assert.equal(cached!.cursor, 'empty');
        pages.set('', Response.json({entries: [folder('/FRESH')], has_more: false, cursor: 'rebuilt'}));
        now = 120_000;
        await reopened.refreshDirectory();
        assert.equal((await list(''))!.map(entry => entry.name).join(), 'FRESH');
        assert.equal(calls.join(), 'ROOT,first,more,complete,empty,ROOT');
    });

    it('uploads with the cached revision and lets Dropbox reject a stale revision', async () => {
        const cloud = dropbox();
        const other = cloud.open();
        await other.write(file, record(file, 3));
        const calls: string[] = [];
        const remote = new DropboxSaves((method, args, bytes) => {
            calls.push(method);
            return cloud.transfer(method, args, bytes);
        });
        const list = remote.mountedListing();
        await list(dir);
        calls.length = 0;
        await remote.write(file, record(file, 4));
        await remote.write(file, record(file, 4, 4));
        assert.equal((await list(dir))![0].size, 2);
        assert.equal(calls.join(), 'upload,upload');
        await other.write(file, record(file, 5));
        calls.length = 0;
        await assert.catchExceptionAsync(() => remote.write(file, record(file, 6)));
        assert.equal(calls.join(), 'upload');
        assert.equal((await other.read(file))!.content[0], 5);
    });

    it('uses the exact PSP folders, raw file bytes, and external changes on every listing', async () => {
        const {open, files, metadata, lists, uploads, downloads} = dropbox();
        const first = open();
        await first.replace([record(dir), record(file, 8), record(slot, 8), record('PSP/GAME/Game.iso', 1)], []);
        assert.equal(uploads.join(','), '/' + file + ',/' + slot);
        assert.equal(files.get('/' + file)!.join(','), '8');
        assert.equal((await first.list(dir))![0].name, file);
        const moved = '/' + dir + '/Moved.BIN';
        metadata.set(moved, {...metadata.get('/' + file), path_display: moved});
        files.set(moved, files.get('/' + file)!);
        metadata.delete('/' + file);
        files.delete('/' + file);
        assert.equal((await first.list(dir))![0].name, moved.slice(1));
        assert.equal(lists.join(','), '/' + dir + ',/' + dir);
        assert.equal(downloads.length, 0);
        assert.equal((await first.read(moved.slice(1)))!.content[0], 8);
        assert.equal(downloads.join(','), moved);
        await first.replace([record(slot, 4)], [dir + '/Moved.BIN', dir]);
        assert.equal(files.size, 1);
        assert.equal(metadata.has('/' + dir), false);
        assert.equal((await open().read(slot))!.content[0], 4);
    });

    it('follows Dropbox cursors, filters unrelated paths, and rejects mismatched downloads', async () => {
        const cloud = dropbox();
        await cloud.open().replace([record(file, 1)], []);
        const paged = new DropboxSaves(async (method, args) => {
            if (method === 'list_folder') return Response.json({has_more: true, entries: [], cursor: 'next'});
            assert.equal(method, 'list_folder/continue');
            assert.equal(args.cursor, 'next');
            return Response.json({has_more: false, entries: [...cloud.metadata.values(),
                {'.tag': 'file', path_display: '/PSP/GAME/Game.iso'}]});
        });
        assert.equal((await paged.list(dir))!.length, 1);
        cloud.files.set('/' + file, new Uint8Array(0));
        await assert.catchExceptionAsync(() => cloud.open().read(file));
        await assert.catchExceptionAsync(() => cloud.open().replace([], [dir]));
        assert.equal(cloud.metadata.has('/' + file), true);
    });

    it('refuses to overwrite a file that changed between metadata lookup and upload', async () => {
        const cloud = dropbox();
        await cloud.open().replace([record(file, 3)], []);
        const other = new DropboxSaves(async (method, args, body) => {
            if (method === 'upload') await cloud.open().replace([record(file, 8)], []);
            return cloud.transfer(method, args, body);
        });
        await assert.catchExceptionAsync(() => other.replace([record(file, 5)], []));
        assert.equal((await cloud.open().read(file))!.content[0], 8);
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
            assert.equal((await saves.list('PSP/SAVESTATES'))![0].size, 1);
            assert.equal((await saves.read(slot))!.content[0], 7);
        } finally {
            port1.close();
            port2.close();
        }
    });
});
