import {t} from './locale';
import {indexedDbOpenAsync} from '../hle/vfs/indexeddb';
import {isSavePath, type SaveMirror, type StorageRecord} from '../hle/vfs/vfs_storage';
import {DropboxSaves, SaveConflict, SaveUploads, type Transfer} from './dropbox_saves';

const clientId = '4mdwp62ogo4tna1';
const pending = 'jspspemu.dropbox.authorization';
const session = 'jspspemu.dropbox.session';
const unavailable = 'Dropbox no disponible. Los cambios quedan pendientes en este dispositivo.';
const conflict = 'Hay otra versión en Dropbox. Tu cambio sigue pendiente.';
const uploading = 'Subiendo a Dropbox…';
const synced = 'Sincronizado con Dropbox';

function base64Url(bytes: Uint8Array) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function login() {
    const random = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const state = random(), verifier = random(), redirect = location.origin + location.pathname;
    const challenge = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    sessionStorage.setItem(pending, JSON.stringify({state, verifier, redirect}));
    const query = new URLSearchParams({client_id: clientId, response_type: 'code', redirect_uri: redirect,
        code_challenge_method: 'S256', code_challenge: challenge, state, scope: 'files.content.write files.content.read files.metadata.read'});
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

const transfer: Transfer = async (method, args, bytes) => {
    const token = accessToken();
    if (!token) throw new Error(t('Vuelve a iniciar sesión en Dropbox.'));
    const content = method === 'upload' || method === 'download';
    const headers = new Headers({'Authorization': 'Bearer ' + token});
    const json = JSON.stringify(args);
    if (content) {
        // HTTP headers must stay ASCII even for Japanese save file names.
        headers.set('Dropbox-API-Arg', json.replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));
        if (bytes) headers.set('Content-Type', 'application/octet-stream');
    } else headers.set('Content-Type', 'application/json');
    const host = content ? 'content' : 'api';
    const result = await fetch('https://' + host + '.dropboxapi.com/2/files/' + method, {
        method: 'POST', headers, body: content ? bytes as Uint8Array<ArrayBuffer> | undefined : json,
        signal: AbortSignal.timeout(bytes ? 120000 : 30000)
    });
    if (result.status === 401 && accessToken() === token) sessionStorage.removeItem(session);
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
    progress(t('Copia guardada en Dropbox.'));
}

async function restore(progress: Progress) {
    const saves = new DropboxSaves(transfer);
    const entries = (await saves.list('PSP', true) ?? []).filter(entry => isSavePath(entry.name));
    if (!entries.length) throw new Error(t('La copia no contiene partidas ni estados.'));
    const files: [string, StorageRecord][] = [];
    for (const {name, directory, ...metadata} of entries) {
        progress(t('Recuperando…') + ' ' + (files.length + 1) + ' / ' + entries.length);
        const record = directory ? {name, directory, ...metadata, content: new Uint8Array(0)} : await saves.read(name);
        if (!record) throw new SaveConflict();
        files.push([name, record]);
    }
    await (await storage()).replaceAsync(files, []);
    progress(t('Copia recuperada en este navegador.'));
}

export function setupDropbox(confirmAction: (title: string, text: string) => Promise<boolean>, busy: () => boolean,
        open: () => void, notice: (text: string, error?: boolean) => void, updateSlots: () => Promise<void>) {
    const dialog = document.getElementById('cloud') as HTMLDialogElement;
    const button = (name: string) => document.getElementById('cloud-' + name) as HTMLButtonElement;
    const progress = (text: string) => document.getElementById('cloud-status')!.textContent = text;
    let warning = '';
    let syncing = false;
    let lastSync = '';
    let uploads: SaveUploads | undefined;
    let timer: number | undefined;
    let retry = 5000;
    let managing = false;
    function queue() {
        const owner = account();
        if (!owner) return;
        if (uploads?.owner !== owner) {
            const scoped: Transfer = (method, args, bytes) => {
                if (account() !== owner) throw new Error(t(unavailable));
                return transfer(method, args, bytes);
            };
            uploads = new SaveUploads(owner, storage(), new DropboxSaves(scoped));
        }
        return uploads;
    }
    function failed(error: unknown) {
        const message = error instanceof SaveConflict ? conflict : !accessToken() ? 'Vuelve a iniciar sesión en Dropbox.' : unavailable;
        if (warning !== message) notice(t(message), true);
        warning = message;
        if (dialog.open) progress(t(message));
        refresh();
        console.warn('Dropbox', error);
        if (accessToken() && !(error instanceof SaveConflict)) {
            schedule(retry);
            retry = Math.min(60000, retry * 2);
        }
    }
    function success() {
        retry = 5000;
        warning = '';
        lastSync = new Date().toLocaleTimeString(document.documentElement.lang);
        refresh();
        if (dialog.open) progress(summary());
    }
    function summary() {
        return warning ? t(warning) : syncing ? t(uploading) : lastSync ? t(synced) + ' · ' + lastSync : '';
    }
    async function sync(checkRemote = true) {
        if (managing) return;
        clearTimeout(timer);
        timer = undefined;
        const current = queue();
        if (!current) {
            if (uploads) failed(new Error(t('Vuelve a iniciar sesión en Dropbox.')));
            return;
        }
        try {
            await current.flush();
            if (uploads !== current) return;
            if (checkRemote) await current.remote.list('PSP');
            if (uploads !== current) return;
            if (syncing && !timer) {
                syncing = false;
                notice(t(synced));
            }
            success();
        } catch (error) {
            if (uploads === current) failed(error);
            return;
        }
        // The game can stop while a worker is updating its slot list.
        if (checkRemote) await updateSlots().catch(error => console.warn('Save slots', error));
    }
    // Coalesce a game's small writes and upload from IndexedDB on the page.
    // A worker can shut down immediately after saving without losing the job.
    function schedule(delay = 250) {
        clearTimeout(timer);
        timer = window.setTimeout(() => {
            timer = undefined;
            void sync(!!warning);
        }, delay);
    }
    function refresh() {
        const connected = !!accessToken();
        button('login').hidden = connected;
        document.getElementById('cloud-actions')!.hidden = !connected;
        document.getElementById('cloud-state')!.textContent = warning ? t(warning) : syncing ? t(uploading) :
            connected ? t('Sesión iniciada · Guardado automático de partidas y estados') : t('Inicia sesión para guardar partidas y estados');
    }
    async function run(action: (progress: Progress) => Promise<void>) {
        const buttons = dialog.querySelectorAll('button');
        buttons.forEach(b => b.disabled = true);
        dialog.oncancel = event => event.preventDefault();
        managing = true;
        try {
            // Finish staged changes before an explicit local import or export.
            await uploads?.flush();
            await action(progress);
            uploads = undefined;
            warning = '';
        }
        catch (error) { progress(error instanceof Error ? error.message : String(error)); }
        finally {
            managing = false;
            if (accessToken() && !uploads) void sync();
            dialog.oncancel = null;
            buttons.forEach(b => b.disabled = false);
            refresh();
        }
    }
    document.getElementById('show-cloud')!.onclick = () => {
        refresh();
        progress(summary());
        dialog.showModal();
    };
    // An installed PWA may still have the previous HTML during an update.
    const syncButton = button('sync');
    if (syncButton) syncButton.onclick = async () => {
        syncButton.disabled = true;
        progress(t('Conectando…'));
        try { await sync(); } finally { syncButton.disabled = false; }
    };
    button('login').onclick = async () => {
        if (!busy() || await confirmAction(t('Iniciar sesión'), t('Se cerrará el juego para ir a Dropbox.'))) await run(login);
    };
    button('logout').onclick = () => {
        clearTimeout(timer);
        uploads = undefined;
        warning = lastSync = '';
        syncing = false;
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
    window.addEventListener('online', () => void sync());
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            if (syncing) schedule(0);
        } else if (uploads) void sync();
    });
    const params = new URLSearchParams(location.search);
    if (sessionStorage.getItem(pending) && (params.has('code') || params.has('error'))) {
        open();
        dialog.showModal();
        progress(t('Conectando…'));
        void run(async () => { await connect(params); progress(t('Sesión iniciada.')); });
    } else if (accessToken()) void sync();

    function mount(): SaveMirror | undefined {
        const saves = queue();
        if (!saves) return;
        async function attempt<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
            if (saves !== uploads || warning === unavailable || !sessionStorage.getItem(session)) return fallback;
            try {
                if (!accessToken()) throw new Error(t('Vuelve a iniciar sesión en Dropbox.'));
                return await operation();
            } catch (error) {
                if (saves === uploads) failed(error);
                return fallback;
            }
        }
        return {
            list: (folder, recursive) => attempt(() => saves.remote.list(folder, recursive), undefined),
            read: key => attempt(() => saves.remote.read(key), undefined),
            uploadOwner: async () => saves === uploads ? saves.owner : undefined,
            queued: () => {
                if (saves !== uploads) return;
                if (!syncing && !warning) notice(t(uploading));
                syncing = true;
                refresh();
                schedule(document.hidden ? 0 : 250);
            },
            // After logout a running game keeps its local Memory Stick.
            replace: async () => {},
        };
    }
    return {mount, async check() {
        if (!uploads) return;
        // Opening the slot picker needs only the current SAVESTATES listing.
        await updateSlots().catch(error => console.warn('Save slots', error));
    }, get warning() { return warning ? t(warning) : undefined; }};
}
