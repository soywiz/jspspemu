import {t} from './locale';
import { indexedDbOpenAsync } from '../hle/vfs/indexeddb';
import type { StorageRecord } from '../hle/vfs/vfs_storage';

const clientId = '4mdwp62ogo4tna1';
const pending = 'jspspemu.dropbox.authorization';
const session = 'jspspemu.dropbox.session';
const indexPath = '/jspspemu-memory-stick.json';
const chunkSize = 16 * 1024 * 1024;
const invalid = 'La copia de la Memory Stick está dañada o no es compatible.';
type Entry = Omit<StorageRecord, 'content' | 'created' | 'date'> & {
    key: string, created?: string, date: string, blocks: string[], size: number
};

function base64Url(bytes: Uint8Array) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function digest(bytes: Uint8Array<ArrayBuffer>) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}
async function blockName(bytes: Uint8Array<ArrayBuffer>) {
    // Dropbox paths are case insensitive.
    return '/jspspemu-' + Array.from(await digest(bytes), n => n.toString(16).padStart(2, '0')).join('') + '.bin';
}

async function login() {
    const random = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const state = random(), verifier = random(), redirect = location.origin + location.pathname;
    const challenge = base64Url(await digest(new TextEncoder().encode(verifier)));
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

async function transfer(path: string, body?: Uint8Array<ArrayBuffer>) {
    const token = accessToken();
    if (!token) throw new Error(t('Vuelve a iniciar sesión en Dropbox.'));
    const action = body ? 'upload' : 'download';
    const headers = new Headers({'Authorization': 'Bearer ' + token,
        'Dropbox-API-Arg': JSON.stringify(body ? {path, mode: 'overwrite', mute: true} : {path})});
    if (body) headers.set('Content-Type', 'application/octet-stream');
    const result = await fetch('https://content.dropboxapi.com/2/files/' + action, {method: 'POST', headers, body});
    if (result.status === 401) sessionStorage.removeItem(session);
    if (!result.ok) throw new Error(result.status === 409 && !body ? t('No se encontró la copia en Dropbox.') :
        'Dropbox (HTTP ' + result.status + ').');
    return result;
}

const storage = () => indexedDbOpenAsync('psp_storage', 3, ['files']);
type Progress = (text: string) => void;

async function backup(progress: Progress) {
    const db = await storage();
    const keys = (await db.keysAsync()).filter(isSavePath);
    const files: Entry[] = [];
    const uploaded = new Set<string>();
    for (const key of keys) {
        const record: StorageRecord = await db.getAsync(key);
        if (!record?.exists || !isSavePath(record.name)) continue;
        progress(t('Guardando…') + ' ' + (files.length + 1) + ' / ' + keys.length);
        const {content, date, created, ...metadata} = record;
        const blocks: string[] = [];
        for (let i = 0; i < content.length; i += chunkSize) {
            const block = content.slice(i, i + chunkSize);
            const path = await blockName(block);
            if (!uploaded.has(path)) await transfer(path, block);
            uploaded.add(path);
            blocks.push(path);
        }
        files.push({...metadata, key, date: date.toISOString(), created: created?.toISOString(), blocks, size: content.length});
    }
    if (!files.some(file => !file.directory)) throw new Error(t('No hay partidas ni estados que guardar.'));
    // Commit the index last so a failed upload leaves the previous backup readable.
    await transfer(indexPath, new TextEncoder().encode(JSON.stringify({version: 1, files})));
    progress(t('Copia guardada en Dropbox.'));
}

function validName(name: string) {
    return typeof name === 'string' && name.length > 0 && !/[\\:\0]/.test(name) &&
        name.split('/').every(part => !!part && part !== '.' && part !== '..');
}
export function isSavePath(path: string) {
    return validName(path) && /^PSP\/(SAVEDATA|SAVESTATES)\//i.test(path);
}
async function restore(progress: Progress) {
    const index = await (await transfer(indexPath)).json();
    if (index?.version !== 1 || !Array.isArray(index.files)) throw new Error(t(invalid));
    const files = new Map<string, StorageRecord>();
    for (const file of index.files as Entry[]) {
        const {key, name, size, date, created, directory, shortName, readOnly, blocks} = file;
        // Older backups could contain other Memory Stick folders. Leave these local.
        if (!isSavePath(key) || !isSavePath(name)) continue;
        if (files.has(key) || !Number.isFinite(Date.parse(date)) ||
            (created !== undefined && !Number.isFinite(Date.parse(created))) ||
            (shortName !== undefined && (!validName(shortName) || shortName.includes('/'))) ||
            !Number.isSafeInteger(size) || size < 0 || !Array.isArray(blocks) || blocks.length !== Math.ceil(size / chunkSize)) {
            throw new Error(t(invalid));
        }
        progress(t('Recuperando…') + ' ' + (files.size + 1) + ' / ' + index.files.length);
        const content = new Uint8Array(size);
        for (let i = 0; i < blocks.length; ++i) {
            const path = blocks[i];
            if (typeof path !== 'string' || !/^\/jspspemu-[a-f0-9]{64}\.bin$/.test(path)) throw new Error(t(invalid));
            const bytes = new Uint8Array(await (await transfer(path)).arrayBuffer());
            if (bytes.length !== Math.min(size - i * chunkSize, chunkSize) || await blockName(bytes) !== path) throw new Error(t(invalid));
            content.set(bytes, i * chunkSize);
        }
        files.set(key, {name, content, date: new Date(date), created: created ? new Date(created) : undefined,
            directory: !!directory, readOnly: !!readOnly, shortName, exists: true});
    }
    // Only touch local files once the entire backup has been checked.
    if (!files.size) throw new Error(t('La copia no contiene partidas ni estados.'));
    await (await storage()).replaceAsync(Array.from(files), []);
    progress(t('Copia recuperada en este navegador.'));
}

export function setupDropbox(confirmAction: (title: string, text: string) => Promise<boolean>, busy: () => boolean, open: () => void) {
    const dialog = document.getElementById('cloud') as HTMLDialogElement;
    const button = (name: string) => document.getElementById('cloud-' + name) as HTMLButtonElement;
    const progress = (text: string) => document.getElementById('cloud-status')!.textContent = text;
    function refresh() {
        const connected = !!accessToken();
        button('login').hidden = connected;
        document.getElementById('cloud-actions')!.hidden = !connected;
        document.getElementById('cloud-state')!.textContent = connected ? t('Sesión iniciada para guardar partidas y estados') : t('Inicia sesión para guardar partidas y estados');
    }
    async function run(action: (progress: Progress) => Promise<void>) {
        const buttons = dialog.querySelectorAll('button');
        buttons.forEach(b => b.disabled = true);
        dialog.oncancel = event => event.preventDefault();
        try { await action(progress); }
        catch (error) { progress(error instanceof Error ? error.message : String(error)); }
        finally {
            dialog.oncancel = null;
            buttons.forEach(b => b.disabled = false);
            refresh();
        }
    }
    document.getElementById('show-cloud')!.onclick = () => {
        refresh();
        progress('');
        dialog.showModal();
    };
    button('login').onclick = async () => {
        if (!busy() || await confirmAction(t('Iniciar sesión'), t('Se cerrará el juego para ir a Dropbox.'))) await run(login);
    };
    button('logout').onclick = () => { sessionStorage.removeItem(session); refresh(); progress(t('Sesión cerrada.')); };
    button('backup').onclick = async () => {
        if (await confirmAction(t('Guardar en Dropbox'), t('Se actualizará la copia de tus partidas y estados en Dropbox.'))) await run(backup);
    };
    button('restore').onclick = async () => {
        if (busy()) return progress(t('Cierra el juego actual antes de recuperar la copia.'));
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
}
