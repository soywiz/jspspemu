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

export class Config {
	language = PspLanguages.ENGLISH;
	buttonPreference = ButtonPreference.NA;
	nickname = "USERNAME";
	adhocChannel = 0;
	wlanPowerSave = true;
	wlanAccessPoints: WlanAccessPoint[] = [];
	wlanProfiles: Record<number, string> = {};
	dateFormat = PspDateFormat.YYYYMMDD;
	use12HourClock = false;
	timezoneMinutes = -5 * 60;
	daylightSavingTime = false;
	parentalLevel = 0;
	memoryStickInserted = true;
	memoryStickFreeBytes = defaultMemoryStickFreeBytes;

	constructor() {
		this.language = Config.detectLanguage();
	}

	static detectLanguage() {
		if (typeof navigator == 'undefined') return PspLanguages.ENGLISH;
		if (!navigator.language) return PspLanguages.ENGLISH;
		// en_US
		switch (navigator.language.split(/[_\-]/g)[0]) {
			case 'ja': return PspLanguages.JAPANESE;
			case 'en': return PspLanguages.ENGLISH;
			case 'fr': return PspLanguages.FRENCH;
			case 'es': return PspLanguages.SPANISH;
			case 'de': return PspLanguages.GERMAN;
			case 'it': return PspLanguages.ITALIAN;
			case 'nl': return PspLanguages.DUTCH;
			case 'pt': return PspLanguages.PORTUGUESE;
			case 'ru': return PspLanguages.RUSSIAN;
			case 'ko': return PspLanguages.KOREAN;
			// @TODO which value have navigators for chinese?
			case 'zh': return PspLanguages.TRADITIONAL_CHINESE;
			case 'zh2': return PspLanguages.SIMPLIFIED_CHINESE;
			default: return PspLanguages.ENGLISH;
		}
	}
}
