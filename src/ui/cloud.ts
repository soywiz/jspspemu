import {t} from './locale';
import {indexedDbOpenAsync} from '../hle/vfs/indexeddb';
import {isSavePath, type SaveMirror, type StorageRecord} from '../hle/vfs/vfs_storage';
import {DropboxSaves, indexPath, SaveConflict, SaveUploads, type Transfer} from './dropbox_saves';

const clientId = '4mdwp62ogo4tna1';
const pending = 'jspspemu.dropbox.authorization';
const session = 'jspspemu.dropbox.session';
const unavailable = 'Dropbox no disponible. Las partidas se guardan en este dispositivo.';

function base64Url(bytes: Uint8Array) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function login() {
    const random = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const state = random(), verifier = random(), redirect = location.origin + location.pathname;
    const challenge = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    sessionStorage.setItem(pending, JSON.stringify({state, verifier, redirect}));
    const query = new URLSearchParams({client_id: clientId, response_type: 'code', redirect_uri: redirect,
        code_challenge_method: 'S256', code_challenge: challenge, state, scope: 'files.content.write files.content.read'});
    location.assign('https://www.dropbox.com/oauth2/authorize?' + query);
}

async function connect(params: URLSearchParams) {
    const {state, verifier, redirect} = JSON.parse(sessionStorage.getItem(pending)!);
    sessionStorage.removeItem(pending);
    history.replaceState(null, '', location.pathname);
    const code = params.get('code');
    if (!code || !state || state !== params.get('state')) throw new Error(t('No se pudo confirmar el inicio de sesión.'));
    const response = await fetch('https://api.dropboxapi.com/oauth2/token', {
        method: 'POST', body: new URLSearchParams({client_id: clientId, grant_type: 'authorization_code',
            code, code_verifier: verifier, redirect_uri: redirect})
    });
    if (!response.ok) throw new Error(t('No se pudo iniciar sesión en Dropbox.'));
    const data = await response.json();
    sessionStorage.setItem(session, JSON.stringify({account: data.account_id, token: data.access_token, expires: Date.now() + data.expires_in * 1000}));
}

function accessToken(): string | undefined {
    const value = JSON.parse(sessionStorage.getItem(session) ?? 'null');
    if (value?.expires > Date.now()) return value.token;
    sessionStorage.removeItem(session);
}

function account(): string | undefined {
    if (!accessToken()) return;
    const value = JSON.parse(sessionStorage.getItem(session)!);
    // Older sessions did not keep account_id. Never guess which account
    // should receive their uploads after an explicit sign-out.
    if (!value.account) {
        value.account = crypto.randomUUID();
        sessionStorage.setItem(session, JSON.stringify(value));
    }
    return value.account;
}

const transfer: Transfer = async (path, body, revision) => {
    const token = accessToken();
    if (!token) throw new Error(t('Vuelve a iniciar sesión en Dropbox.'));
    const action = body ? 'upload' : 'download';
    // Blocks are content-addressed. Only publish the index against the revision we actually read.
    const mode = revision === undefined ? 'overwrite' : revision === null ? 'add' : {'.tag': 'update', update: revision};
    const headers = new Headers({'Authorization': 'Bearer ' + token,
        'Dropbox-API-Arg': JSON.stringify(body ? {path, mode, mute: true, strict_conflict: revision !== undefined} : {path})});
    if (body) headers.set('Content-Type', 'application/octet-stream');
    const result = await fetch('https://content.dropboxapi.com/2/files/' + action, {
        method: 'POST', headers, body, signal: AbortSignal.timeout(30000)
    });
    if (result.status === 401 && accessToken() === token) sessionStorage.removeItem(session);
    if (result.status === 409 && body && path === indexPath) throw new SaveConflict();
    if (!result.ok && !(result.status === 409 && !body && path === indexPath)) throw new Error('Dropbox (HTTP ' + result.status + ').');
    return result;
};

let database: ReturnType<typeof indexedDbOpenAsync> | undefined;
const storage = () => database ??= indexedDbOpenAsync('psp_storage', 3, ['files']).catch(error => {
    database = undefined;
    throw error;
});
type Progress = (text: string) => void;

async function backup(progress: Progress) {
    const db = await storage();
    const owner = account();
    const pending = owner ? await db.pendingAsync(owner) : [];
    const keys = (await db.keysAsync()).filter(isSavePath);
    async function* records() {
        let count = 0, any = false;
        for (const key of keys) {
            const record: StorageRecord = await db.getAsync(key);
            if (!record?.exists || !isSavePath(record.name)) continue;
            progress(t('Guardando…') + ' ' + ++count + ' / ' + keys.length);
            if (!record.directory) any = true;
            yield record;
        }
        if (!any) throw new Error(t('No hay partidas ni estados que guardar.'));
    }
    // Merge explicit imports with saves that are still only on another device.
    await new DropboxSaves(transfer).replace(records(), []);
    await db.acknowledgeAsync(pending.filter(change => !change.deleted));
    progress(t('Copia guardada en Dropbox.'));
}

async function restore(progress: Progress) {
    const saves = new DropboxSaves(transfer);
    const entries = await saves.list();
    if (!entries.length) throw new Error(t('La copia no contiene partidas ni estados.'));
    const files: [string, StorageRecord][] = [];
    for (const {name} of entries) {
        progress(t('Recuperando…') + ' ' + (files.length + 1) + ' / ' + entries.length);
        files.push([name, (await saves.read(name))!]);
    }
    await (await storage()).replaceAsync(files, []);
    progress(t('Copia recuperada en este navegador.'));
}

export function setupDropbox(confirmAction: (title: string, text: string) => Promise<boolean>, busy: () => boolean,
        open: () => void, warn: Progress) {
    const dialog = document.getElementById('cloud') as HTMLDialogElement;
    const button = (name: string) => document.getElementById('cloud-' + name) as HTMLButtonElement;
    const progress = (text: string) => document.getElementById('cloud-status')!.textContent = text;
    let offline = false;
    let uploads: SaveUploads | undefined;
    let timer: number | undefined;
    let retry = 5000;
    let managing = false;
    function queue() {
        const owner = account();
        if (!owner) return;
        if (uploads?.owner !== owner) {
            const scoped: Transfer = (path, body, revision) => {
                if (account() !== owner) throw new Error(t(unavailable));
                return transfer(path, body, revision);
            };
            uploads = new SaveUploads(owner, storage(), new DropboxSaves(scoped));
        }
        return uploads;
    }
    function failed(error: unknown) {
        if (!offline) warn(t(unavailable));
        offline = true;
        refresh();
        console.warn('Dropbox', error);
    }
    // Coalesce a game's small writes and upload from IndexedDB on the page.
    // A worker can shut down immediately after saving without losing the job.
    function schedule(delay = 250) {
        clearTimeout(timer);
        timer = window.setTimeout(async () => {
            if (managing) return;
            const current = queue();
            if (!current) {
                if (uploads) failed(new Error(t('Vuelve a iniciar sesión en Dropbox.')));
                return;
            }
            try {
                await current.flush();
                if (uploads !== current) return;
                retry = 5000;
                offline = false;
                refresh();
            } catch (error) {
                if (uploads !== current) return;
                failed(error);
                if (accessToken() && !(error instanceof SaveConflict)) {
                    schedule(retry);
                    retry = Math.min(60000, retry * 2);
                }
            }
        }, delay);
    }
    function refresh() {
        const connected = !!accessToken();
        button('login').hidden = connected;
        document.getElementById('cloud-actions')!.hidden = !connected;
        document.getElementById('cloud-state')!.textContent = offline ? t(unavailable) :
            connected ? t('Sesión iniciada · Guardado automático de partidas y estados') : t('Inicia sesión para guardar partidas y estados');
    }
    async function run(action: (progress: Progress) => Promise<void>) {
        const buttons = dialog.querySelectorAll('button');
        buttons.forEach(b => b.disabled = true);
        dialog.oncancel = event => event.preventDefault();
        managing = true;
        try {
            // An explicit backup or restore must not race an older index commit.
            await uploads?.running?.catch(() => {});
            await action(progress);
            uploads = undefined;
            offline = false;
        }
        catch (error) { progress(error instanceof Error ? error.message : String(error)); }
        finally {
            managing = false;
            if (accessToken()) schedule(0);
            dialog.oncancel = null;
            buttons.forEach(b => b.disabled = false);
            refresh();
        }
    }
    document.getElementById('show-cloud')!.onclick = () => {
        refresh();
        progress(offline ? t(unavailable) : '');
        dialog.showModal();
    };
    button('login').onclick = async () => {
        if (!busy() || await confirmAction(t('Iniciar sesión'), t('Se cerrará el juego para ir a Dropbox.'))) await run(login);
    };
    button('logout').onclick = () => {
        clearTimeout(timer);
        uploads = undefined;
        offline = false;
        sessionStorage.removeItem(session);
        refresh();
        progress(t('Sesión cerrada.'));
    };
    button('backup').onclick = async () => {
        if (busy()) return progress(t('Cierra el juego actual antes de gestionar copias.'));
        if (await confirmAction(t('Subir partidas y estados locales'), t('Se sobrescribirán las partidas y los estados del mismo nombre en Dropbox.'))) await run(backup);
    };
    button('restore').onclick = async () => {
        if (busy()) return progress(t('Cierra el juego actual antes de gestionar copias.'));
        if (await confirmAction(t('Recuperar copia'), t('Los archivos locales del mismo nombre se sobrescribirán.'))) await run(restore);
    };
    refresh();
    window.addEventListener('launcher-language', refresh);
    window.addEventListener('online', () => schedule(0));
    if (accessToken()) schedule(0);
    const params = new URLSearchParams(location.search);
    if (sessionStorage.getItem(pending) && (params.has('code') || params.has('error'))) {
        open();
        dialog.showModal();
        progress(t('Conectando…'));
        void run(async () => { await connect(params); progress(t('Sesión iniciada.')); });
    }

    function mount(browsing = false): SaveMirror | undefined {
        if (browsing && offline) return;
        // Check the remote index again on each game launch.
        if (!browsing && !uploads?.running) uploads = undefined;
        const saves = queue();
        if (!saves) return;
        async function attempt<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
            if (offline || saves !== uploads || !sessionStorage.getItem(session)) return fallback;
            try {
                if (!accessToken()) throw new Error(t('Vuelve a iniciar sesión en Dropbox.'));
                return await operation();
            } catch (error) {
                failed(error);
                schedule(retry);
                return fallback;
            }
        }
        return {
            list: () => attempt(() => saves.list(), []),
            read: key => attempt(() => saves.remote.read(key), undefined),
            uploadOwner: async () => saves === uploads ? saves.owner : undefined,
            queued: () => schedule(),
            // After logout a running game keeps its local Memory Stick.
            replace: async () => {},
        };
    }
    return {mount, get warning() { return offline ? t(unavailable) : undefined; }};
}
