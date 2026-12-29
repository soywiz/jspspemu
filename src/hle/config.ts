import {ButtonPreference, PspLanguages} from "./structs";

export const memoryStickClusterBytes = 32 * 1024;
export const defaultMemoryStickFreeBytes = Math.floor(1024 ** 3 * 0.95);

export const enum PspDateFormat {
	YYYYMMDD = 0,
	MMDDYYYY = 1,
	DDMMYYYY = 2,
}

export interface WlanAccessPoint {
	ssid: string;
	bssid: Uint8Array;
	channel: number;
	strength: number;
	security: number;
	localNetwork?: boolean;
}

export interface WlanProxy {
	enabled: boolean;
	hostname: string;
	port: number;
}

export interface WlanIpv4Settings {
	manual: boolean;
	ip?: number;
	mask?: number;
	gateway?: number;
	manualDns?: boolean;
	primaryDns?: number;
	secondaryDns?: number;
}

export const wlanAuthOptionMax = {security: 3, eapType: 1, wpaKeyType: 1} as const;
export const wlanAuthCredentialSize = {wepKey: 27, eapUsername: 128, eapPassword: 128, wpaKey: 65} as const;
export type WlanAuthOption = keyof typeof wlanAuthOptionMax;
export type WlanAuthCredential = keyof typeof wlanAuthCredentialSize;
export type WlanAuthentication = Partial<Record<WlanAuthOption, number> & Record<WlanAuthCredential, Uint8Array>>;

export interface WlanProfile {
	name: string;
	ssid: string;
	proxy?: WlanProxy;
	proxyCredentials?: {username?: Uint8Array; password?: Uint8Array};
	ipv4?: WlanIpv4Settings;
	startBrowser?: boolean;
	wifiConfig?: number;
	authentication?: WlanAuthentication;
}

export const wlanProxyCredentialSize = 128;

export type WlanProfiles = Partial<Record<number, string | WlanProfile>>;

export function copyWlanProfile(profile: WlanProfile): WlanProfile {
	const {proxy, proxyCredentials, ipv4, authentication} = profile;
	return {...profile, proxy: proxy && {...proxy}, ipv4: ipv4 && {...ipv4}, proxyCredentials: proxyCredentials && {
		username: proxyCredentials.username?.slice(), password: proxyCredentials.password?.slice(),
	}, authentication: authentication && {
		...authentication, wepKey: authentication.wepKey?.slice(), wpaKey: authentication.wpaKey?.slice(),
		eapUsername: authentication.eapUsername?.slice(), eapPassword: authentication.eapPassword?.slice(),
	}};
}

export function normalizeProxyHostname(hostname: string) {
	if (!hostname || /[\s\x00-\x1f\x7f:/?#[\]@%\\]/.test(hostname)) return undefined;
	try { return new URL(`http://${hostname}/`).hostname; }
	catch { return undefined; }
}

// The index is the PSP system language ID, including the two Chinese scripts.
export const pspLanguageTags = ['ja', 'en', 'fr', 'es', 'de', 'it', 'nl', 'pt', 'ru', 'ko', 'zh-Hant', 'zh-Hans'] as const;

export class Config {
	language = PspLanguages.ENGLISH;
	buttonPreference = ButtonPreference.NA;
	nickname = "USERNAME";
	adhocChannel = 0;
	wlanPowerSave = true;
	wlanAccessPoints: WlanAccessPoint[] = [];
	wlanProfiles: WlanProfiles = {};
	dateFormat = PspDateFormat.YYYYMMDD;
	use12HourClock = false;
    // The host's current offset already includes any daylight saving adjustment.
    timezoneMinutes = -new Date().getTimezoneOffset();
	daylightSavingTime = false;
	parentalLevel = 0;
	memoryStickInserted = true;
	memoryStickFreeBytes = defaultMemoryStickFreeBytes;

	constructor() {
		this.language = Config.detectLanguage();
	}

	wlanProfile(id: number, profiles = this.wlanProfiles): WlanProfile | undefined {
		const profile = profiles?.[id];
		return typeof profile === 'string' ? {name: profile, ssid: profile} : profile;
	}

	static detectLanguage(preferences?: readonly string[]): PspLanguages {
		if (!preferences && typeof navigator !== 'undefined') {
			preferences = navigator.languages?.length ? navigator.languages : [navigator.language];
		}
		for (const tag of preferences ?? []) {
			const [language, ...parts] = (tag || '').toLowerCase().split(/[-_]/);
			if (language === 'zh') {
				const traditional = parts.includes('hant') || (!parts.includes('hans') &&
					parts.some(part => ['tw', 'hk', 'mo'].includes(part)));
				return traditional ? PspLanguages.TRADITIONAL_CHINESE : PspLanguages.SIMPLIFIED_CHINESE;
			}
			const id = pspLanguageTags.findIndex(code => code === language);
			if (id >= 0) return id;
		}
		return PspLanguages.ENGLISH;
	}
}
