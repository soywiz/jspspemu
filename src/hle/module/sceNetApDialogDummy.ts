import {EmulatorContext} from '../../emu/context';
import {registerStateCallback} from '../../global/state_callback';
import {Stream} from '../../global/stream';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import {I32, nativeFunction, PTR} from '../utils';
import {ApctlEvent, ApctlState, sceNetApctl} from './sceNetApctl';
import {NetParam, sceUtility_netparam_internal} from './sceUtility';

const enum DialogState { Idle, Connecting, Connected, Disconnected }
const minimumProfileSize = 0x1ec;
const eapProfileSize = 0x2ec;
const wpaProfileSize = 0x330;

export class sceNetApDialogDummy {
    private handler?: number;
    private state = DialogState.Idle;
    private error = 0;
    private connected = false;
    private disconnected = false;

    constructor(private context: EmulatorContext) { }

    private get apctl() {
        return this.context.moduleManager.getByName('sceNetApctl').getInstance(sceNetApctl)!;
    }

    private static readonly observeApctl = registerStateCallback('apDialog.observeApctl', (
        dialog: sceNetApDialogDummy, previous: ApctlState, next: ApctlState, event: ApctlEvent, error: number,
    ) => {
        if (event === ApctlEvent.Error) dialog.error = error;
        if (next === ApctlState.GotIp) dialog.connected = true;
        if (next === ApctlState.Disconnected && previous !== ApctlState.Scanning) dialog.disconnected = true;
    });

    @nativeFunction(0xBB73FF67, 150)
    @I32 sceNetApDialogDummyInit() {
        if (this.handler !== undefined) return Errors.ERROR_ALREADY;
        const handler = this.apctl.addLocalHandler(sceNetApDialogDummy.observeApctl(this));
        if (handler >= 0x80000000) return handler;
        this.handler = handler;
        this.state = DialogState.Idle;
        return 0;
    }

    @nativeFunction(0xF213BE65, 150)
    @I32 sceNetApDialogDummyTerm() {
        if (this.handler !== undefined) this.apctl.removeLocalHandler(this.handler);
        this.handler = undefined;
        return 0;
    }

    @nativeFunction(0x3811281E, 150)
    @I32 sceNetApDialogDummyConnect(@PTR profile: Stream | null) {
        if (!profile) return Errors.ERROR_INVALID_POINTER;
        this.connected = this.disconnected = false;
        this.error = 0;
        const state = this.apctl.currentState;
        if (state >= 0x80000000) return state;
        if (state === ApctlState.GotIp) {
            this.connected = true;
            return 0;
        }
        if (state !== ApctlState.Disconnected) return Errors.ERROR_BUSY;
        const configured = this.configureProfile(profile);
        if (configured !== 0) return configured;
        const result = this.apctl.sceNetApctlConnect(0);
        if (result === 0) this.state = DialogState.Connecting;
        return result;
    }

    @nativeFunction(0xCA9BE5BF, 150)
    @I32 sceNetApDialogDummyGetState(@PTR output: Stream | null) {
        if (!output || output.available < 8) return Errors.ERROR_INVALID_POINTER;
        if (this.connected) {
            this.connected = false;
            this.state = DialogState.Connected;
        } else if (this.disconnected) {
            this.disconnected = false;
            this.state = DialogState.Disconnected;
        }
        output.writeInt32(this.state).writeInt32(this.error);
        return 0;
    }

    private configureProfile(profile: Stream) {
        if (profile.available < minimumProfileSize) return Errors.ERROR_INVALID_POINTER;
        const word = (offset: number) => profile.sliceWithLength(offset, 4).readUInt32();
        const security = word(0x24);
        const addressMode = word(0x38);
        const manualDns = word(0x13c) === 1;
        const proxy = word(0x160) === 1;
        const eap = word(0x1e8) === 1;
        const wpa = security === 3 || security === 4;
        if ((wpa && profile.available < wpaProfileSize) || (eap && profile.available < eapProfileSize)) {
            return Errors.ERROR_INVALID_POINTER;
        }
        if (addressMode === 2) return Errors.ERROR_NETPARAM_BAD_PARAM;

        const text = (offset: number, length: number) => {
            const bytes = new Uint8Array(length + 1);
            bytes.set(profile.sliceWithLength(offset, length).readBytes(length));
            return Stream.fromUint8Array(bytes);
        };
        const address = (offset: number) => {
            const field = text(offset, 16);
            if (manualDns || field.slice().readUInt8()) return field;
            return Stream.fromUint8Array(new TextEncoder().encode('0.0.0.0\0'));
        };
        const fields: [NetParam, number | Stream][] = [[NetParam.Ssid, text(0, 32)]];
        if (security === 1 || security === 2) fields.push([NetParam.WepKey, text(0x28, 13)]);
        if (wpa) fields.push([NetParam.WpaKeyType, word(0x2ec)], [NetParam.WpaKey, text(0x2f0, 64)]);
        fields.push([NetParam.Security, security <= 4 ? security : 0]);
        if (addressMode === 1) {
            fields.push([NetParam.Ip, text(0x3c, 16)], [NetParam.Netmask, text(0x4c, 16)], [NetParam.Gateway, text(0x5c, 16)]);
        }
        fields.push([NetParam.StaticIp, Number(addressMode === 1)], [NetParam.ManualDns, Number(manualDns)],
            [NetParam.PrimaryDns, address(0x140)], [NetParam.SecondaryDns, address(0x150)]);
        if (proxy) fields.push([NetParam.ProxyServer, text(0x164, 128)], [NetParam.ProxyPort, profile.sliceWithLength(0x1e4, 2).readUInt16()]);
        fields.push([NetParam.UseProxy, Number(proxy)]);
        if (eap) fields.push([NetParam.EapUsername, text(0x1ec, 128)], [NetParam.EapPassword, text(0x26c, 128)]);
        fields.push([NetParam.EapType, Number(eap)]);

        const utility = this.context.moduleManager.getByName('sceUtility_netparam_internal').getInstance(sceUtility_netparam_internal)!;
        utility.sceUtilityDeleteNetParam(0);
        const created = utility.sceUtilityCreateNetParam(0);
        if (created !== 0) return created;
        const scalar = Stream.fromSize(4);
        for (const [param, value] of fields) {
            if (typeof value === 'number') scalar.slice().writeUInt32(value);
            const result = utility.sceUtilitySetNetParam(param, typeof value === 'number' ? scalar.slice() : value);
            if (result !== 0) return result;
        }
        return 0;
    }
}
