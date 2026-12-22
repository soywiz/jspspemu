export const dropboxClientId = '4mdwp62ogo4tna1';

type Credentials = {account: string; token: string; expires: number; refresh: string};
export type SessionStore = (update?: (current?: Credentials) => Credentials | undefined) => Promise<Credentials | undefined>;

// Keep credentials outside the Memory Stick, its logs, and the service worker cache.
// Check and update in one transaction so a late refresh cannot undo a logout.
const sessionStore: SessionStore = update => new Promise((resolve, reject) => {
    const open = indexedDB.open('jspspemu.dropbox', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('session');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('session', update ? 'readwrite' : 'readonly');
        const store = tx.objectStore('session');
        const request = store.get('current');
        let value: Credentials | undefined;
        request.onsuccess = () => {
            value = request.result;
            if (!update) return;
            const next = update(value);
            if (value === next) return;
            value = next;
            if (value) store.put(value, 'current');
            else store.delete('current');
        };
        tx.oncomplete = () => resolve(value);
        tx.onabort = () => reject(tx.error);
        db.close();
    };
});

function tokenRequest(params: Record<string, string>) {
    return fetch('https://api.dropboxapi.com/oauth2/token', {
        method: 'POST', body: new URLSearchParams({client_id: dropboxClientId, ...params}),
        cache: 'no-store', signal: AbortSignal.timeout(30000)
    });
}

export class DropboxSession {
    private current?: Credentials;
    private refreshing?: Promise<void>;

    constructor(private store = sessionStore, private request = tokenRequest) {}

    get account() { return this.current?.account; }

    async restore() {
        this.current = await this.store();
    }

    async connect(code: string, verifier: string, redirect: string) {
        const response = await this.request({grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect});
        if (!response.ok) return false;
        const data = await response.json();
        if (!data.account_id || !data.access_token || !data.refresh_token || !(data.expires_in > 0)) return false;
        this.current = await this.store(() => ({
            account: data.account_id, token: data.access_token, refresh: data.refresh_token,
            expires: Date.now() + data.expires_in * 1000
        }));
        return true;
    }

    async logout() {
        const previous = this.current;
        this.current = undefined;
        await this.store(saved => saved?.refresh === previous?.refresh ? undefined : saved);
    }

    private async renew(previous: Credentials) {
        const response = await this.request({grant_type: 'refresh_token', refresh_token: previous.refresh});
        const data = await response.json();
        if (previous !== this.current) return;
        if (!response.ok || !data.access_token || !(data.expires_in > 0)) {
            // Offline, throttling and server errors must leave the account and
            // its pending local saves connected for the next retry.
            if (response.status === 400 && data.error === 'invalid_grant') await this.logout();
            throw new Error('Dropbox (HTTP ' + response.status + ').');
        }
        const saved = await this.store(value => value?.refresh === previous.refresh ? {
            account: previous.account, refresh: data.refresh_token || previous.refresh,
            token: data.access_token, expires: Date.now() + data.expires_in * 1000
        } : value);
        if (this.current === previous) this.current = saved?.account === previous.account ? saved : undefined;
    }

    async send(operation: (token: string) => Promise<Response>) {
        const owner = this.account;
        for (let attempt = 0; attempt < 2; attempt++) {
            const current = this.current;
            if (!current || current.account !== owner) break;
            if (current.expires <= Date.now() + 30000) {
                await (this.refreshing ??= this.renew(current).finally(() => { this.refreshing = undefined; }));
            }
            const session = this.current;
            if (!session || session.account !== owner) break;
            const response = await operation(session.token);
            if (response.status !== 401 || attempt) return response;
            // Another request may already have renewed this same access token.
            if (session === this.current) session.expires = 0;
        }
        throw new Error('Dropbox session ended');
    }
}
