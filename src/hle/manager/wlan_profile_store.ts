import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {copyWlanProfile, wlanAuthCredentialSize, wlanAuthOptionMax, wlanProxyCredentialSize,
    type Config, type WlanAuthCredential, type WlanAuthOption, type WlanProfile, type WlanProfiles} from '../config';
import type {MyStorage} from '../vfs/indexeddb';
import {isIPv4} from './inet_lan';

const profileKey = 'wlan-profiles-v1';
type SavedProfiles = Partial<Record<number, WlanProfile | null>>;

interface ProfileChange {
    id: number;
    profile: WlanProfile | null;
    clearDraft?: boolean;
}

export type WlanProfileEdit = (profiles: Readonly<WlanProfiles>) => ProfileChange | number;

function setProfile(profiles: WlanProfiles, id: number, profile: WlanProfile | null) {
    if (profile === null) delete profiles[id];
    else profiles[id] = profile;
}

function applySavedProfiles(profiles: WlanProfiles, saved: SavedProfiles) {
    for (const [id, profile] of Object.entries(saved)) {
        if (profile !== undefined) setProfile(profiles, Number(id), profile);
    }
}

function readSavedProfiles(data: SavedProfiles | undefined): SavedProfiles {
    if (data === undefined) return {};
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('Invalid wireless profile store');
    const saved: SavedProfiles = {};
    for (const [id, profile] of Object.entries(data)) {
        if (!/^(?:[1-9]|1\d|2[0-4])$/.test(id)) throw new TypeError('Invalid wireless profile slot');
        if (profile === null) {
            saved[Number(id)] = null;
            continue;
        }
        if (typeof profile?.name !== 'string' || typeof profile.ssid !== 'string') throw new TypeError('Invalid wireless profile');
        const {name, ssid, proxy, proxyCredentials, ipv4, startBrowser, wifiConfig, authentication} = profile;
        if (proxy !== undefined && (typeof proxy?.hostname !== 'string' || typeof proxy.enabled !== 'boolean' ||
            !Number.isInteger(proxy.port) || proxy.port < 0 || proxy.port > 0xffff)) throw new TypeError('Invalid wireless profile proxy');
        if (ipv4 !== undefined && (typeof ipv4?.manual !== 'boolean' ||
            (ipv4.manualDns !== undefined && typeof ipv4.manualDns !== 'boolean') ||
            [ipv4.ip, ipv4.mask, ipv4.gateway, ipv4.primaryDns, ipv4.secondaryDns]
                .some(address => address !== undefined && !isIPv4(address)))) {
            throw new TypeError('Invalid wireless profile IPv4 settings');
        }
        if (startBrowser !== undefined && typeof startBrowser !== 'boolean') throw new TypeError('Invalid wireless profile browser setting');
        if (wifiConfig !== undefined && (!Number.isInteger(wifiConfig) || wifiConfig < 0 || wifiConfig > 3)) {
            throw new TypeError('Invalid wireless provider setting');
        }
        if (proxyCredentials !== undefined && (!proxyCredentials || typeof proxyCredentials !== 'object' ||
            [proxyCredentials.username, proxyCredentials.password].some(bytes => bytes !== undefined &&
                (!(bytes instanceof Uint8Array) || bytes.length >= wlanProxyCredentialSize || bytes.includes(0))))) {
            throw new TypeError('Invalid wireless profile proxy credentials');
        }
        if (authentication !== undefined) {
            if (!authentication || typeof authentication !== 'object' || Array.isArray(authentication)) {
                throw new TypeError('Invalid wireless profile authentication');
            }
            for (const key of Object.keys(wlanAuthOptionMax) as WlanAuthOption[]) {
                const value = authentication[key];
                if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > wlanAuthOptionMax[key])) {
                    throw new TypeError('Invalid wireless profile authentication option');
                }
            }
            for (const key of Object.keys(wlanAuthCredentialSize) as WlanAuthCredential[]) {
                const bytes = authentication[key];
                if (bytes !== undefined && (!(bytes instanceof Uint8Array) || bytes.length >= wlanAuthCredentialSize[key] || bytes.includes(0))) {
                    throw new TypeError('Invalid wireless profile authentication credential');
                }
            }
        }
        saved[Number(id)] = copyWlanProfile({name, ssid, proxy, proxyCredentials, ipv4, startBrowser, wifiConfig, authentication});
    }
    return saved;
}

export function applyWlanProfileEdit(config: Config, change: ProfileChange | number) {
    if (typeof change === 'number') return change;
    const profiles = config.wlanProfiles ??= {};
    setProfile(profiles, change.id, change.profile);
    if (change.clearDraft) profiles[0] = {name: '', ssid: ''};
    return 0;
}

class RejectedProfileEdit extends Error {
    constructor(readonly result: number, readonly saved: SavedProfiles) { super('Wireless profile edit rejected'); }
}

export class WlanProfileStore {
    private loaded?: boolean;
    private loading?: Promise<boolean>;

    constructor(private config: Config, private open: () => Promise<MyStorage>) { }

    load(retry = false): Promise<boolean> | undefined {
        if (this.loaded === true || (this.loaded === false && !retry)) return;
        return this.loading ??= Promise.resolve().then(this.open).then(async database => {
            const saved = readSavedProfiles(await database.getAsync(profileKey));
            applySavedProfiles(this.config.wlanProfiles ??= {}, saved);
            return this.loaded = true;
        }).catch(() => this.loaded = false).finally(() => { this.loading = undefined; });
    }

    async update(edit: WlanProfileEdit) {
        try {
            if (await this.load(true) === false) return Errors.ERROR_ERRNO_IO_ERROR;
            const database = await this.open();
            let committed: {saved: SavedProfiles; change: ProfileChange} | undefined;
            await database.updateAsync<SavedProfiles>(profileKey, previous => {
                const saved = readSavedProfiles(previous);
                const profiles = {...this.config.wlanProfiles};
                applySavedProfiles(profiles, saved);
                const change = edit(profiles);
                if (typeof change === 'number') throw new RejectedProfileEdit(change, saved);
                committed = {saved, change};
                return {...saved, [change.id]: change.profile};
            });
            if (!committed) return Errors.ERROR_ERRNO_IO_ERROR;
            applySavedProfiles(this.config.wlanProfiles ??= {}, committed.saved);
            return applyWlanProfileEdit(this.config, committed.change);
        } catch (error) {
            if (!(error instanceof RejectedProfileEdit)) return Errors.ERROR_ERRNO_IO_ERROR;
            applySavedProfiles(this.config.wlanProfiles ??= {}, error.saved);
            return error.result;
        }
    }
}
