import type {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction, U32} from '../utils';

const invalidArgument = 0x80550003;
const profileAge = 24;
// NP uses locale IDs rather than the system utility's language enum.
const localeCodes = [1041, 1033, 1036, 3082, 1031, 1040, 1043, 2070, 1049, 1042, 1028, 2052];

export class sceNp {
	constructor(private context: EmulatorContext) { }

    private onlineId?: string;

    @nativeFunction(0x857B47D3, 150, {disableInsideInterrupt: true})
    @I32 sceNpInit() {
        this.onlineId = this.configuredOnlineId();
        return 0;
    }

    @nativeFunction(0x37E1E274, 150, {disableInsideInterrupt: true})
    @I32 sceNpTerm() {
        this.onlineId = undefined;
        return 0;
    }

    @nativeFunction(0x4B5C71C8, 150)
    @I32 sceNpGetOnlineId(@U32 output: number) { return this.writeProfile(output, 20); }

    @nativeFunction(0x633B5F71, 150)
    @I32 sceNpGetNpId(@U32 output: number) { return this.writeProfile(output, 36); }

    @nativeFunction(0x7E0864DF, 150)
    @I32 sceNpGetUserProfile(@U32 output: number) { return this.writeProfile(output, 216); }

    private writeProfile(output: number, size: number) {
        const {memory} = this.context;
        if (!output || !memory.isValidRange(output, size)) return invalidArgument;
        memory.memset(output, 0, size);
        const onlineId = this.onlineId ?? this.configuredOnlineId();
        memory.getPointerStream(output, size)!.writeStringz(onlineId);
        return 0;
    }

    private configuredOnlineId() {
        const nickname = this.context.config.nickname;
        return /^[A-Za-z0-9_-]{3,16}$/.test(nickname) ? nickname : '';
    }

    @nativeFunction(0xA0BE3C4B, 150)
    @I32 sceNpGetAccountRegion(@U32 country: number, @U32 region: number) {
        const {memory} = this.context;
        if (!country || !region || !memory.isValidRange(country, 4) || !memory.isValidRange(region, 4)) return invalidArgument;
        memory.getPointerStream(country, 4)!.writeString('us\0\0');
        memory.getPointerStream(region, 4)!.writeString('c9\0\0');
        return 0;
    }

    @nativeFunction(0xCDCC21D3, 150)
    @I32 sceNpGetMyLanguages(@U32 languages: number) {
        const {config, memory} = this.context;
        if (!languages || (languages & 3) || !memory.isValidRange(languages, 16)) return invalidArgument;
        memory.memset(languages, 0, 16);
        memory.sw(languages, localeCodes[config.language] ?? localeCodes[1]);
        return 0;
    }

    @nativeFunction(0xBB069A87, 150)
    @I32 sceNpGetContentRatingFlag(@U32 parental: number, @U32 age: number) {
        if (!this.validWord(parental) || !this.validWord(age)) return invalidArgument;
        this.context.memory.sw(parental, this.parentalControl);
        this.context.memory.sw(age, profileAge);
        return 0;
    }

    @nativeFunction(0x1D60AE4B, 150)
    @I32 sceNpGetChatRestrictionFlag(@U32 flag: number) {
        if (!this.validWord(flag)) return invalidArgument;
        this.context.memory.sw(flag, this.parentalControl);
        return 0;
    }

    private get parentalControl() { return Number(this.context.config.parentalLevel > 0); }

    private validWord(address: number) {
        return address !== 0 && (address & 3) === 0 && this.context.memory.isValidRange(address, 4);
    }
}
