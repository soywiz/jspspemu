import {t} from './locale';
import {indexedDbOpenAsync} from '../hle/vfs/indexeddb';
import {isSavePath, type SaveMirror, type StorageRecord} from '../hle/vfs/vfs_storage';
import {DropboxSaves, indexPath, type Transfer} from './dropbox_saves';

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
    sessionStorage.setItem(session, JSON.stringify({token: data.access_token, expires: Date.now() + data.expires_in * 1000}));
}

function accessToken(): string | undefined {
    const value = JSON.parse(sessionStorage.getItem(session) ?? 'null');
    if (value?.expires > Date.now()) return value.token;
    sessionStorage.removeItem(session);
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
    if (result.status === 401) sessionStorage.removeItem(session);
    if (!result.ok && !(result.status === 409 && !body && path === indexPath)) throw new Error('Dropbox (HTTP ' + result.status + ').');
    return result;
};

const storage = () => indexedDbOpenAsync('psp_storage', 3, ['files']);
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
        try { await action(progress); offline = false; }
        catch (error) { progress(error instanceof Error ? error.message : String(error)); }
        finally {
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
    button('logout').onclick = () => { offline = false; sessionStorage.removeItem(session); refresh(); progress(t('Sesión cerrada.')); };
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
    const params = new URLSearchParams(location.search);
    if (sessionStorage.getItem(pending) && (params.has('code') || params.has('error'))) {
        open();
        dialog.showModal();
        progress(t('Conectando…'));
        void run(async () => { await connect(params); progress(t('Sesión iniciada.')); });
    }

    function mount(browsing = false): SaveMirror | undefined {
        if (browsing && offline) return;
        if (!accessToken()) return;
        if (offline) {
            offline = false;
            refresh();
        }
        const saves = new DropboxSaves(transfer);
        let active = true;
        async function attempt<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
            if (!active || !sessionStorage.getItem(session)) return fallback;
            try {
                if (!accessToken()) throw new Error(t('Vuelve a iniciar sesión en Dropbox.'));
                return await operation();
            } catch (error) {
                // StorageVfs commits locally first. Never overwrite a newer remote
                // revision or reload an old remote file after an upload failed.
                active = false;
                offline = true;
                refresh();
                console.warn('Dropbox', error);
                warn(t(unavailable));
                return fallback;
            }
        }
        return {
            list: () => attempt(() => saves.list(), []),
            read: key => attempt(() => saves.read(key), undefined),
            replace: (added, removed) => attempt(() => saves.replace(added, removed), undefined),
        };
    }
    return {mount, get warning() { return offline ? t(unavailable) : undefined; }};
}
