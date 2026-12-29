import {PspCtrlButtons} from '../../core/controller';
import type {CpuState} from '../../core/cpu/cpu_core';
import {InterruptHandler, PspInterrupts} from '../../core/interrupt';
import {pspModelForMemory} from '../../core/psp_model';
import type {EmulatorContext} from '../../emu/context';
import {registerStateCallback} from '../../global/state_callback';
import type {Stream} from '../../global/stream';
import {SceKernelErrors} from '../SceKernelErrors';
import {CPUSTATE, I32, I64, nativeFunction, PTR, U32, VOID} from '../utils';
import {sceLed_driver} from './sceLed';
import {sceNetApctl} from './sceNetApctl';
import {scePower} from './scePower';
import {sceRtc} from './sceRtc';

type WlanStatus = 'switch' | 'power';
type StateCallbackSlot = 'lowBatteryCallback' | 'acSupplyCallback' | 'acSupply2Callback' | 'holdCallback' | 'powerSwitchCallback' |
    'alarmCallback' | 'umdSwitchCallback' | 'headphoneConnectCallback' | 'headphoneRemotePowerCallback' | 'headphoneRemoteWakeupCallback';
type CallbackSlot = 'switchCallback' | 'powerCallback' | StateCallbackSlot;
interface SysconCallback { address: number; argument: number; gp: number; }
const enum ResetDevice { Psp = 1, Wlan = 4 }
const enum PowerSupplyStatus { BatteryEquipped = 0x02, LowBattery = 0x20, UsbSupply = 0x40, BatteryCharging = 0x80 }
const enum UsbChargingStatus { Reset = 0, Disabled = 4, Enabled = 6 }
const wlanIndicator = 1;

export class sceSyscon_driver {
    private static readonly notifyWlan = registerStateCallback('syscon.notifyWlan',
        ({driver, status, value}: {driver: sceSyscon_driver; status: WlanStatus; value: number}) => driver.interruptWlan(status, value));
    private static readonly notifyStateChange = registerStateCallback('syscon.notifyBattery',
        ({driver, slot, value}: {driver: sceSyscon_driver; slot: StateCallbackSlot; value: number}) => driver.interruptCallback(slot, value));
    private static readonly onHoldChanged = registerStateCallback('syscon.controllerHoldChanged',
        (driver: sceSyscon_driver, held: number) => driver.scheduleStateCallback('holdCallback', held));
    private static readonly onAlarmChanged = registerStateCallback('syscon.rtcAlarmChanged',
        (driver: sceSyscon_driver, alarmed: number) => driver.scheduleStateCallback('alarmCallback', alarmed));
    private static readonly restoreCallbackGp = registerStateCallback('syscon.callbackGp', (gp: number, state: CpuState) => { state.GP = gp; });
    private switchCallback?: SysconCallback;
    private powerCallback?: SysconCallback;
    private lowBatteryCallback?: SysconCallback;
    private acSupplyCallback?: SysconCallback;
    private acSupply2Callback?: SysconCallback;
    private holdCallback?: SysconCallback;
    private powerSwitchCallback?: SysconCallback;
    private umdSwitchCallback?: SysconCallback;
    private alarmCallback?: SysconCallback;
    private headphoneConnectCallback?: SysconCallback;
    private headphoneRemotePowerCallback?: SysconCallback;
    private headphoneRemoteWakeupCallback?: SysconCallback;
    private memoryStickPower = 1;
    private wlanLedControl = -1;

    constructor(private context: EmulatorContext) { }

    private get rtc() { return this.context.moduleManager.getByName('sceRtc').getInstance(sceRtc)!; }

    @nativeFunction(0xFC32141A, 150)
    @nativeFunction(0x22240B41, 660)
    @I32 sceSysconGetPowerSupplyStatus(@PTR output: Stream | null) {
        const {battery, memory} = this.context;
        let status = 0;
        if (battery.isPresent) {
            status |= PowerSupplyStatus.BatteryEquipped;
            if (battery.isChargingOnAc) status |= PowerSupplyStatus.BatteryCharging;
            if (battery.isLowBattery && pspModelForMemory(memory).series >= 2) status |= PowerSupplyStatus.LowBattery;
            if (battery.usbPower) status |= PowerSupplyStatus.UsbSupply;
        }
        return this.writeWord(output, status);
    }

    @nativeFunction(0xE9FF8226, 280)
    @nativeFunction(0x2BE8EBC2, 660)
    @I32 sceSysconSetUSBStatus(@U32 status: number) {
        const command = status & 0xFF;
        if (!pspModelForMemory(this.context.memory).usbChargingSupported ||
            (command !== UsbChargingStatus.Reset && command !== UsbChargingStatus.Disabled && command !== UsbChargingStatus.Enabled)) {
            return SceKernelErrors.ERROR_NOT_SUPPORTED;
        }
        this.context.battery.usbChargingAllowed = command === UsbChargingStatus.Enabled;
        this.context.moduleManager.getByName('scePower').getInstance(scePower)!.updateUsbCharging();
        return 0;
    }

    @nativeFunction(0x19D5A97A, 100)
    @nativeFunction(0x89A2024D, 660)
    @I32 sceSysconCtrlCharge(@U32 allow: number) {
        this.context.battery.acChargingAllowed = (allow & 0xFF) !== 0;
        return 0;
    }

    @nativeFunction(0xC5075828, 100)
    @nativeFunction(0x27F94EE6, 660)
    @I32 sceSysconForbidChargeBattery() { return this.sceSysconCtrlCharge(0); }

    @nativeFunction(0xEAB13FBE, 100)
    @nativeFunction(0x5EDEDED6, 660)
    @I32 sceSysconPermitChargeBattery() { return this.sceSysconCtrlCharge(1); }

    @nativeFunction(0x18BFBE65, 150)
    @I32 sceSysconCtrlLED(@U32 indicator: number, @U32 powered: number) {
        if (indicator > 3) return SceKernelErrors.ERROR_INVALID_INDEX;
        if (indicator === 3 && pspModelForMemory(this.context.memory).pommel < 0x300) {
            return SceKernelErrors.ERROR_NOT_SUPPORTED;
        }
        const led = this.context.moduleManager.getByName('sceLed_driver').getInstance(sceLed_driver)!;
        if (indicator === wlanIndicator) this.wlanLedControl = (powered << 24) >> 24;
        led.setIndicatorPower(indicator, powered !== 0);
        return 0;
    }

    @nativeFunction(0x8CBC7987, 100)
    @I32 sceSysconResetDevice(@U32 device: number, @U32 mode: number) {
        if (device === ResetDevice.Psp && mode !== 1 && mode !== 2) return SceKernelErrors.ERROR_INVALID_MODE;

        // The firmware sends a single device byte. Bit 7 requests a WLAN controller reset.
        const request = (device | (mode !== 0 ? 0x80 : 0)) & 0xFF;
        if ((request & 0x3F) !== ResetDevice.Wlan) return SceKernelErrors.ERROR_NOT_SUPPORTED;
        if (request & 0x80) this.dropRadioConnections();
        else if (device === ResetDevice.Wlan && this.wlanLedControl === 1) this.sceSysconCtrlLED(wlanIndicator, 1);
        return 0;
    }

    @nativeFunction(0xEA5B9823, 100)
    @nativeFunction(0x8AE7E22C, 370)
    @nativeFunction(0x5C4F4361, 380)
    @nativeFunction(0xC715A540, 395)
    @nativeFunction(0xFED8B679, 420)
    @nativeFunction(0xBFB957F3, 500)
    @nativeFunction(0x7182551B, 570)
    @nativeFunction(0x0D7477A5, 600)
    @nativeFunction(0xA2B95839, 630)
    @nativeFunction(0xC8DB7B74, 660)
    @I32 sceSysconIsAlarmed() { return this.rtc.sceRtcIsAlarmed(); }

    @nativeFunction(0xA068B3D0, 100)
    @nativeFunction(0xC4D1ABF7, 370)
    @nativeFunction(0x12BC7086, 380)
    @nativeFunction(0x438C658E, 395)
    @nativeFunction(0x9195CFF4, 420)
    @nativeFunction(0xBB17DCDD, 500)
    @nativeFunction(0xF98BCE05, 570)
    @nativeFunction(0x4BAEC2F6, 600)
    @nativeFunction(0x1E9F1794, 630)
    @nativeFunction(0x2B7A0D32, 660)
    @I32 sceSysconSetAlarmCallback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        const result = this.setCallback('alarmCallback', address, argument, state.GP);
        if (result !== 0) return result;
        this.rtc.setAlarmObserver(address ? sceSyscon_driver.onAlarmChanged(this) : undefined);
        return 0;
    }

    @nativeFunction(0xFD5C58CB, 150)
    @U32 _sceSysconGetBaryonVersion() { return pspModelForMemory(this.context.memory).baryon; }

    @nativeFunction(0x7EC5A957, 150)
    @I32 sceSysconGetBaryonVersion(@PTR output: Stream | null) {
        return this.writeWord(output, this._sceSysconGetBaryonVersion());
    }

    @nativeFunction(0xE7E87741, 150)
    @I32 sceSysconGetPommelVersion(@PTR output: Stream | null) {
        return this.writeWord(output, pspModelForMemory(this.context.memory).pommel);
    }

    @nativeFunction(0x99BBB24C, 100)
    @nativeFunction(0x2749A528, 370)
    @nativeFunction(0xD55A725C, 380)
    @nativeFunction(0x583C0A71, 395)
    @nativeFunction(0xB54121CA, 420)
    @nativeFunction(0x8D31411B, 500)
    @nativeFunction(0x895E11F0, 570)
    @nativeFunction(0x3B4D7F65, 600)
    @nativeFunction(0x62EAAA17, 630)
    @nativeFunction(0x1088ABA8, 660)
    @I32 sceSysconCtrlMsPower(@I32 value: number) {
        this.memoryStickPower = (value << 24) >> 24;
        return 0;
    }

    @nativeFunction(0x628F2351, 100)
    @nativeFunction(0xA4DDA869, 370)
    @nativeFunction(0x238E2631, 380)
    @nativeFunction(0x51471088, 395)
    @nativeFunction(0x43597A77, 420)
    @nativeFunction(0x37CE5FEB, 500)
    @nativeFunction(0x0A39E600, 570)
    @nativeFunction(0x9141E498, 600)
    @nativeFunction(0x3A67BD9B, 630)
    @nativeFunction(0x7672103B, 660)
    @I32 sceSysconGetMsPowerCtrl() { return this.memoryStickPower ?? 1; }

    @nativeFunction(0xAD555CE5, 100)
    @nativeFunction(0xD71FFC69, 370)
    @nativeFunction(0x4F1FBB31, 380)
    @nativeFunction(0xCF99ED19, 395)
    @nativeFunction(0x00BE5698, 420)
    @nativeFunction(0x99B1350A, 500)
    @nativeFunction(0xBB14D9A5, 570)
    @nativeFunction(0x17B5F203, 600)
    @nativeFunction(0x6552B9B1, 630)
    @nativeFunction(0x599EB8A0, 660)
    @I32 sceSysconSetLowBatteryCallback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setCallback('lowBatteryCallback', address, argument, state.GP);
    }

    @nativeFunction(0xE540E532, 100)
    @nativeFunction(0xE31CA09E, 370)
    @nativeFunction(0xA7027F13, 380)
    @nativeFunction(0xBC848718, 395)
    @nativeFunction(0xFAD66DFB, 420)
    @nativeFunction(0x7A3CF713, 500)
    @nativeFunction(0xA4CB83DF, 570)
    @nativeFunction(0x76986BED, 600)
    @nativeFunction(0x6AB36FE6, 630)
    @nativeFunction(0x657DCEF7, 660)
    @I32 sceSysconSetAcSupplyCallback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setCallback('acSupplyCallback', address, argument, state.GP);
    }

    @nativeFunction(0x4AB44BFC, 380)
    @nativeFunction(0x2488E5CA, 395)
    @nativeFunction(0x64C0D24E, 420)
    @nativeFunction(0xE23C4829, 500)
    @nativeFunction(0xD5D8748E, 570)
    @nativeFunction(0x6B8C9E3F, 600)
    @nativeFunction(0x9C99FD01, 630)
    @nativeFunction(0xAA1B32D4, 660)
    @I32 sceSysconSetAcSupply2Callback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setCallback('acSupply2Callback', address, argument, state.GP);
    }

    batteryChanged(acChanged: boolean, lowChanged: boolean) {
        const {isAcSupplied, isLowBattery} = this.context.battery;
        if (lowChanged) this.scheduleStateCallback('lowBatteryCallback', Number(isLowBattery));
        if (acChanged) {
            this.scheduleStateCallback('acSupplyCallback', Number(isAcSupplied));
            this.scheduleStateCallback('acSupply2Callback', Number(isAcSupplied));
        }
    }

    private scheduleStateCallback(slot: StateCallbackSlot, value: number) {
        if (this[slot]) this.context.threadManager.clock.schedule(0, sceSyscon_driver.notifyStateChange({driver: this, slot, value}));
    }

    @nativeFunction(0xF6BB4649, 100)
    @nativeFunction(0xF1275EC9, 370)
    @nativeFunction(0xCEFC8C4A, 380)
    @nativeFunction(0x70F257D9, 395)
    @nativeFunction(0x40FFDF1B, 420)
    @nativeFunction(0xDAAB2914, 500)
    @nativeFunction(0x73B8182B, 570)
    @nativeFunction(0x475743E5, 600)
    @nativeFunction(0xB2C3A628, 630)
    @nativeFunction(0x01792223, 660)
    @I32 sceSysconGetHoldSwitch() {
        return Number((this.context.controller.data.buttons & PspCtrlButtons.hold) !== 0);
    }

    @nativeFunction(0x7479DB05, 100)
    @nativeFunction(0xC5030F49, 370)
    @nativeFunction(0xE6C100C7, 380)
    @nativeFunction(0xE5D8370D, 395)
    @nativeFunction(0xBA1F3A37, 420)
    @nativeFunction(0x2A0217BB, 500)
    @nativeFunction(0xFF015972, 570)
    @nativeFunction(0xA6E2325E, 600)
    @nativeFunction(0xC15ECA50, 630)
    @nativeFunction(0x399708EB, 660)
    @I32 sceSysconSetHoldSwitchCallback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        const result = this.setCallback('holdCallback', address, argument, state.GP);
        if (result !== 0) return result;
        this.context.controller.onHoldChanged = address ? sceSyscon_driver.onHoldChanged(this) : undefined;
        return 0;
    }

    @nativeFunction(0xEC0DE439, 100)
    @nativeFunction(0x0C836778, 370)
    @nativeFunction(0xF78BA784, 380)
    @nativeFunction(0x50601CDB, 395)
    @nativeFunction(0x7AE78B67, 420)
    @nativeFunction(0xFC393E09, 500)
    @nativeFunction(0x66C1DBC4, 570)
    @nativeFunction(0xC01768C4, 600)
    @nativeFunction(0x43CAE8DB, 630)
    @nativeFunction(0x47C04A04, 660)
    @U32 sceSysconGetPowerSwitch() { return Number(Boolean(this.context.powerSwitchPressed)); }

    @nativeFunction(0xF281805D, 100)
    @nativeFunction(0x618341C8, 370)
    @nativeFunction(0x8479C7EC, 380)
    @nativeFunction(0x3A70B71D, 395)
    @nativeFunction(0x5D663ACE, 420)
    @nativeFunction(0x6A0F9C69, 500)
    @nativeFunction(0x72CD59D6, 570)
    @nativeFunction(0x235C7D1B, 600)
    @nativeFunction(0x77C8C60A, 630)
    @nativeFunction(0xD76A105E, 660)
    @I32 sceSysconSetPowerSwitchCallback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setCallback('powerSwitchCallback', address, argument, state.GP);
    }

    powerSwitchChanged(pressed: boolean) { this.scheduleStateCallback('powerSwitchCallback', Number(pressed)); }

    @nativeFunction(0x138747DE, 150)
    @I32 sceSysconGetUmdSwitch() { return Number(Boolean(this.context.umdMedia?.inserted)); }

    @nativeFunction(0xD6C2FD5F, 150)
    @I32 sceSysconSetUmdSwitchCallback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setCallback('umdSwitchCallback', address, argument, state.GP);
    }

    umdSwitchChanged(inserted: boolean) { this.scheduleStateCallback('umdSwitchCallback', Number(inserted)); }

    @nativeFunction(0xE0DDFE18, 100)
    @nativeFunction(0x2D6F2728, 660)
    @I32 sceSysconGetHPConnect() { return Number(Boolean(this.context.headphoneConnected)); }

    @nativeFunction(0xBBFB70C0, 100)
    @nativeFunction(0x672B79E8, 660)
    @I32 sceSysconSetHPConnectCallback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setCallback('headphoneConnectCallback', address, argument, state.GP);
    }

    headphoneConnectionChanged(connected: boolean) { this.scheduleStateCallback('headphoneConnectCallback', Number(connected)); }

    @nativeFunction(0x44439604, 100)
    @nativeFunction(0xBB7260C8, 660)
    @I32 sceSysconCtrlHRPower(@I32 control: number) {
        const previous = this.sceSysconGetHRPowerStatus();
        this.context.headphoneRemotePowerControl = (control << 24) >> 24;
        const powered = this.sceSysconGetHRPowerStatus();
        if (powered !== previous) this.scheduleStateCallback('headphoneRemotePowerCallback', powered);
        return 0;
    }

    @nativeFunction(0x3C739F57, 100)
    @nativeFunction(0xD38A3708, 660)
    @I32 sceSysconGetHRPowerCtrl() { return this.context.headphoneRemotePowerControl ?? 0; }

    @nativeFunction(0x71AE1BCE, 100)
    @nativeFunction(0xE58B9388, 660)
    @U32 sceSysconGetHRPowerStatus() { return Number(Boolean(this.context.headphoneRemotePowerControl)); }

    @nativeFunction(0xF953EF93, 310)
    @nativeFunction(0xEF31EF4E, 660)
    @U32 sceSysconGetHRWakeupStatus() { return Number(this.context.headphoneRemote?.wakeup ?? false); }

    @nativeFunction(0x805180D1, 100)
    @nativeFunction(0x21AC8621, 660)
    @I32 sceSysconSetHRPowerCallback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setCallback('headphoneRemotePowerCallback', address, argument, state.GP);
    }

    @nativeFunction(0xA8E34316, 310)
    @nativeFunction(0x39456DE1, 660)
    @I32 sceSysconSetHRWakeupCallback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setCallback('headphoneRemoteWakeupCallback', address, argument, state.GP);
    }

    headphoneRemoteWakeupChanged(wakeup: boolean) { this.scheduleStateCallback('headphoneRemoteWakeupCallback', Number(wakeup)); }

    @nativeFunction(0xBDA16E46, 150)
    @nativeFunction(0x0D87AA65, 370)
    @nativeFunction(0x072F7F9C, 380)
    @nativeFunction(0xBDC8DF8E, 395)
    @nativeFunction(0x893F44B1, 420)
    @nativeFunction(0x9EB91538, 500)
    @nativeFunction(0x939A6AAD, 570)
    @nativeFunction(0x801A15E4, 600)
    @nativeFunction(0xF3186284, 630)
    @nativeFunction(0x2D510164, 660)
    @I32 sceSysconGetWlanSwitch() { return this.context.netManager.wlanSwitch; }

    @nativeFunction(0x0B51E34D, 600)
    @I32 sceSysconSetWlanSwitch(@I32 value: number) {
        const {netManager} = this.context;
        const previous = netManager.wlanSwitchOverride ?? -1;
        const {wlanSwitch, wlanAvailable} = netManager;
        netManager.wlanSwitchOverride = (value << 24) >> 24;
        this.updateRadio(wlanAvailable);
        if (wlanSwitch !== netManager.wlanSwitch) this.notifyWlan('switch', netManager.wlanSwitch);
        return previous;
    }

    @nativeFunction(0xF0ED3255, 150)
    @nativeFunction(0x765F7E9B, 370)
    @nativeFunction(0xCD8BB16F, 380)
    @nativeFunction(0x12DE9052, 395)
    @nativeFunction(0xB6795F04, 420)
    @nativeFunction(0x1E68A8D8, 500)
    @nativeFunction(0x9DC9BF55, 570)
    @nativeFunction(0xB757C11D, 600)
    @nativeFunction(0x741110C5, 630)
    @nativeFunction(0x48448373, 660)
    @I32 sceSysconCtrlWlanPower(@I32 value: number) {
        const {netManager} = this.context;
        const {wlanAvailable} = netManager;
        const power = ((value << 24) >> 24) !== 0;
        const changed = (netManager.wlanPower !== false) !== power;
        netManager.wlanPower = power;
        this.updateRadio(wlanAvailable);
        if (changed) this.notifyWlan('power', Number(power));
        return 0;
    }

    @nativeFunction(0x7016161C, 150)
    @nativeFunction(0x80B88F0C, 370)
    @nativeFunction(0x64DD8ABB, 380)
    @nativeFunction(0x18CAFA4C, 395)
    @nativeFunction(0x536563D4, 420)
    @nativeFunction(0xBEDA2264, 500)
    @nativeFunction(0x54312C75, 570)
    @nativeFunction(0xA2840D70, 600)
    @nativeFunction(0xE42768B0, 630)
    @nativeFunction(0x7216917F, 660)
    @nativeFunction(0xEC37C549, 150)
    @nativeFunction(0x9BC95744, 370)
    @nativeFunction(0x1D384B31, 380)
    @nativeFunction(0x363EF26A, 395)
    @nativeFunction(0x11B36192, 420)
    @nativeFunction(0x42E443D6, 500)
    @nativeFunction(0x774183BA, 570)
    @nativeFunction(0xBB56F7CD, 600)
    @nativeFunction(0xB0151DFD, 630)
    @nativeFunction(0xB5B06B81, 660)
    @I32 sceSysconGetWlanPowerStatus() { return Number(this.context.netManager.wlanPower !== false); }

    @nativeFunction(0x53072985, 150)
    @nativeFunction(0x483D6DBC, 370)
    @nativeFunction(0x74E32754, 380)
    @nativeFunction(0x5CF32EC9, 395)
    @nativeFunction(0xCE22E797, 420)
    @nativeFunction(0x07658618, 500)
    @nativeFunction(0x16EB7C7F, 570)
    @nativeFunction(0xFDEA1FB6, 600)
    @nativeFunction(0xF1D75F96, 630)
    @nativeFunction(0x50446BE5, 660)
    @I32 sceSysconSetWlanSwitchCallback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setCallback('switchCallback', address, argument, state.GP);
    }

    @nativeFunction(0xF9193EC3, 150)
    @nativeFunction(0x303B9A4F, 370)
    @nativeFunction(0x9F3D1E76, 380)
    @nativeFunction(0x10FAC159, 395)
    @nativeFunction(0xCFF4A714, 420)
    @nativeFunction(0x6F2E9B31, 500)
    @nativeFunction(0x819AF4F1, 570)
    @nativeFunction(0xE5087D50, 600)
    @nativeFunction(0x3FD3C02D, 630)
    @nativeFunction(0xD2C053E7, 660)
    @I32 sceSysconSetWlanPowerCallback(@U32 address: number, @U32 argument: number, @CPUSTATE state: CpuState) {
        return this.setCallback('powerCallback', address, argument, state.GP);
    }

    private setCallback(slot: CallbackSlot, address: number, argument: number, gp: number) {
        if (address && ((address & 3) || !this.context.memory.isValidRange(address, 4))) return SceKernelErrors.ERROR_INVALID_POINTER;
        this[slot] = address ? {address, argument, gp} : undefined;
        return 0;
    }

    private updateRadio(wasAvailable: boolean) {
        if (wasAvailable && !this.context.netManager.wlanAvailable) this.dropRadioConnections();
    }

    private dropRadioConnections() {
        const {adhocControl, moduleManager, netManager} = this.context;
        if (adhocControl) adhocControl.onWlanUnavailable();
        else netManager.leaveAdhocGroup();
        const apctl = moduleManager.initializedModules.includes('sceNetApctl') ?
            moduleManager.getByName('sceNetApctl').getInstance(sceNetApctl) : undefined;
        if (apctl) apctl.onWlanUnavailable();
        else netManager.leaveInfrastructure();
    }

    private notifyWlan(status: WlanStatus, value: number) {
        if (status === 'switch' ? this.switchCallback : this.powerCallback) {
            this.context.threadManager.clock.schedule(0, sceSyscon_driver.notifyWlan({driver: this, status, value}));
        }
    }

    private interruptWlan(status: WlanStatus, value: number) {
        this.interruptCallback(status === 'switch' ? 'switchCallback' : 'powerCallback', value);
    }

    private interruptCallback(slot: CallbackSlot, value: number) {
        const callback = this[slot];
        if (!callback) return;
        const handler = new InterruptHandler(0, PspInterrupts.PSP_GPIO_INT);
        handler.address = callback.address;
        handler.argument = callback.argument;
        handler.firstArgument = value;
        handler.prepare = sceSyscon_driver.restoreCallbackGp(callback.gp);
        handler.enabled = true;
        this.context.interruptManager.enqueue(handler);
    }

    private writeWord(output: Stream | null, value: number) {
        if (!output || (output.byteOffset & 3) !== 0 || output.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
        output.writeUInt32(value);
        return 0;
    }
}

export class sceSysreg_driver {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0xE2A5D1EE, 150)
    @U32 sceSysregGetTachyonVersion() { return pspModelForMemory(this.context.memory).tachyon; }

    @nativeFunction(0x4F46EEDE, 150)
    @I64 sceSysregGetFuseId() { return this.context.mediaEngine.fuseId; }

    @nativeFunction(0x8F4F4E96, 150)
    @U32 sceSysregGetFuseConfig() { return this.context.mediaEngine.fuseConfig; }

    @nativeFunction(0x44F6CDA7, 150)
    @nativeFunction(0x3199CF1C, 371)
    @nativeFunction(0x38527743, 660)
    @nativeFunction(0x08E0EE7E, 660)
    @nativeFunction(0x2B3BE2C8, 660)
    @nativeFunction(0xB60FBA15, 660)
    @nativeFunction(0xD74D9041, 660)
    @I32 sceSysregMeBusClockEnable() { return this.context.mediaEngine.setSystemBit(0x50, 0x01, true); }

    @nativeFunction(0x158AD4FC, 150)
    @nativeFunction(0xC4C21CAB, 660)
    @I32 sceSysregMeBusClockDisable() { return this.context.mediaEngine.setSystemBit(0x50, 0x01, false); }

    @nativeFunction(0xC2E0E869, 660)
    @I32 sceSysregAwEdramBusClockEnable() { return this.context.mediaEngine.setAwEdramBusClock(true); }

    @nativeFunction(0x258782A3, 660)
    @I32 sceSysregAwEdramBusClockDisable() { return this.context.mediaEngine.setAwEdramBusClock(false); }

    @nativeFunction(0xDE59DACB, 150)
    @nativeFunction(0xA9997109, 371)
    @nativeFunction(0x457FEBA9, 660)
    @nativeFunction(0x20C9E2C4, 660)
    @nativeFunction(0x97EA6913, 660)
    @nativeFunction(0xA36C4E9E, 660)
    @nativeFunction(0xB70793D7, 660)
    @I32 sceSysregMeResetEnable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x04, true); }

    @nativeFunction(0x2DB0EB28, 150)
    @nativeFunction(0x76220E94, 371)
    @nativeFunction(0x48F1C4AD, 660)
    @nativeFunction(0x2D858336, 660)
    @nativeFunction(0x5F190A4E, 660)
    @nativeFunction(0x8E6586AD, 660)
    @nativeFunction(0xE2606FCB, 660)
    @I32 sceSysregMeResetDisable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x04, false); }

    @nativeFunction(0xD20581EA, 150)
    @nativeFunction(0x1A27B224, 660)
    @I32 sceSysregVmeResetEnable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x10, true); }

    @nativeFunction(0x7558064A, 150)
    @nativeFunction(0xB73D3619, 660)
    @I32 sceSysregVmeResetDisable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x10, false); }

    @nativeFunction(0x9BB70D34, 150)
    @nativeFunction(0x0AE8E549, 660)
    @nativeFunction(0x119647A7, 660)
    @nativeFunction(0x663D5471, 660)
    @nativeFunction(0x86FFE348, 660)
    @nativeFunction(0xD80E8AAF, 660)
    @I32 sceSysregAvcResetEnable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x20, true); }

    @nativeFunction(0xFD6C562B, 150)
    @nativeFunction(0x55FF02E9, 660)
    @I32 sceSysregAvcResetDisable() { return this.context.mediaEngine.setSystemBit(0x4c, 0x20, false); }

    @nativeFunction(0x8B1DD83A, 660)
    @nativeFunction(0x789597AB, 660)
    @nativeFunction(0xE7849809, 660)
    @nativeFunction(0xC7FC7669, 660)
    @nativeFunction(0x643169E5, 660)
    @I32 sceSysreg_driver_8B1DD83A(@I32 index: number) { return this.setIndexedBit(0x50, 0x8000, index); }

    @nativeFunction(0xB1751B06, 660)
    @nativeFunction(0x8E9E76AE, 660)
    @nativeFunction(0xB733A263, 660)
    @nativeFunction(0x823FFD7A, 660)
    @nativeFunction(0x67583EF1, 660)
    @I32 sceSysreg_driver_B1751B06(@I32 index: number) { return this.setIndexedBit(0x58, 0x10000, index); }

    @nativeFunction(0xC1DA05D2, 350)
    @nativeFunction(0x1CD747DC, 370)
    @nativeFunction(0xEE11D026, 380)
    @nativeFunction(0x88E26FBC, 395)
    @nativeFunction(0xF14661EF, 420)
    @nativeFunction(0x7A154A45, 500)
    @nativeFunction(0x9E99AEFC, 570)
    @nativeFunction(0x34EED467, 600)
    @nativeFunction(0x035BD7AA, 630)
    @nativeFunction(0xBE03D832, 660)
    @I32 sceSysregAudioClkoutClkEnable() {
        this.context.mediaEngine.setSystemBit(0x58, 1 << 24, true);
        return 0;
    }

    @nativeFunction(0xDE170397, 350)
    @nativeFunction(0x3F417F1F, 370)
    @nativeFunction(0xE9B6F71B, 380)
    @nativeFunction(0x791BE34D, 395)
    @nativeFunction(0x3ACA8264, 420)
    @nativeFunction(0xCA84A2D9, 500)
    @nativeFunction(0x1B674675, 570)
    @nativeFunction(0x99AAD741, 600)
    @nativeFunction(0xF4181203, 630)
    @nativeFunction(0xB6296512, 660)
    @I32 sceSysregAudioClkoutClkDisable() {
        this.context.mediaEngine.setSystemBit(0x58, 1 << 24, false);
        return 0;
    }

    @nativeFunction(0x4634C9DC, 660)
    @nativeFunction(0xD1999F94, 660)
    @nativeFunction(0x5D3DD0B3, 660)
    @nativeFunction(0x410C74F7, 660)
    @nativeFunction(0xE08034E0, 660)
    @I32 sceSysreg_driver_4634C9DC(@I32 index: number) { return this.setIndexedBit(0x78, 0x80, index); }

    @nativeFunction(0x4B4CCE80, 660)
    @nativeFunction(0x9984A972, 660)
    @nativeFunction(0x94914740, 660)
    @nativeFunction(0xE46A0890, 660)
    @nativeFunction(0x21797DCF, 660)
    @I32 sceSysreg_driver_4B4CCE80() { return this.context.mediaEngine.setSystemBit(0x78, 0x800, true); }

    @nativeFunction(0x41B0337B, 660)
    @nativeFunction(0x9E80B4E2, 660)
    @nativeFunction(0x47966D28, 660)
    @nativeFunction(0x48869494, 660)
    @nativeFunction(0xC4B60AB3, 660)
    @I32 sceSysreg_driver_41B0337B(@I32 value: number) {
        if (value !== 0 && value !== 1) return SceKernelErrors.ERROR_INVALID_VALUE;
        return this.context.mediaEngine.setSystemBit(0x60, 1 << 18, value !== 0);
    }

    @nativeFunction(0x0143E8A8, 660)
    @nativeFunction(0x45596E3F, 660)
    @nativeFunction(0x4643F826, 660)
    @nativeFunction(0x461B8077, 660)
    @nativeFunction(0xD83733C9, 660)
    @I32 sceSysregSemaTryLock(@CPUSTATE state: CpuState) { return this.context.mediaEngine.tryLockSemaphore(state.memory); }

    @nativeFunction(0xDB97C70E, 660)
    @nativeFunction(0x0CFD5A8A, 660)
    @nativeFunction(0x314A489C, 660)
    @nativeFunction(0x0E6301D0, 660)
    @nativeFunction(0xE65B0490, 660)
    @I32 sceSysregSemaUnlock(@CPUSTATE state: CpuState) { return this.context.mediaEngine.unlockSemaphore(state.memory); }

    private setIndexedBit(register: number, bit: number, index: number) {
        if (index !== 0 && index !== 1) return SceKernelErrors.ERROR_INVALID_INDEX;
        return this.context.mediaEngine.setSystemBit(register, bit << index, true);
    }
}

export class sceCodec_driver {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0x376399B6, 660)
    @nativeFunction(0xB2EF6B19, 630)
    @nativeFunction(0x794EE731, 600)
    @VOID sceCodec_driver_376399B6(@I32 enabled: number) {
        const sysreg = this.context.moduleManager.getByName('sceSysreg_driver').getInstance(sceSysreg_driver)!;
        if (enabled) sysreg.sceSysregAudioClkoutClkEnable();
        else sysreg.sceSysregAudioClkoutClkDisable();
    }
}
