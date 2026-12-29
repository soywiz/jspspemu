import {Stream} from "../../global/stream";
import {EmulatorContext} from "../../emu/context";
import {SceKernelErrors} from "../SceKernelErrors";
import {I32, nativeFunction, PTR, U32} from "../utils";

const hprmCallbackSlots = 32;

export class sceHprm {
    private callbackSlots?: Uint32Array;

	constructor(private context: EmulatorContext) { }

    @nativeFunction(0xC7154136, 150)
    @I32 sceHprmRegisterCallback(@I32 requestedSlot: number, @I32 callbackId: number) {
        if (requestedSlot < -1 || requestedSlot >= hprmCallbackSlots) return SceKernelErrors.ERROR_INVALID_INDEX;
        const callbacks = this.context.callbackManager;
        if (!callbacks.get(callbackId)) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_CALLBACK;
        const slots = this.callbackSlots ??= new Uint32Array(hprmCallbackSlots);
        const slot = requestedSlot === -1 ? slots.findIndex(id => !callbacks.get(id)) : requestedSlot;
        if (slot < 0) return SceKernelErrors.ERROR_OUT_OF_MEMORY;
        if (callbacks.get(slots[slot])) return SceKernelErrors.ERROR_ALREADY;
        slots[slot] = callbackId;
        return requestedSlot === -1 ? slot : 0;
    }

    @nativeFunction(0x444ED0B7, 150)
    @nativeFunction(0xFD7DE6CD, 150)
    @I32 sceHprmUnregisterCallback(@I32 slot: number) {
        if (slot < 0 || slot >= hprmCallbackSlots) return SceKernelErrors.ERROR_INVALID_INDEX;
        const slots = this.callbackSlots;
        if (!slots || !this.context.callbackManager.get(slots[slot])) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_CALLBACK;
        slots[slot] = 0;
        return 0;
    }

    headphoneConnectionChanged(connected: boolean) {
        if (!this.callbackSlots) return;
        const devices = Number(connected);
        for (const id of this.callbackSlots) {
            if (id) this.context.callbackManager.notify(id, devices);
        }
    }

    @nativeFunction(0x208DB1BD, 150)
    @U32 sceHprmIsRemoteExist() { return Number(Boolean(this.context.headphoneRemote)); }

    @nativeFunction(0x219C58F1, 150)
    @U32 sceHprmIsMicrophoneExist() { return 0; }

    @nativeFunction(0x7E69EDA4, 150)
    @U32 sceHprmIsHeadphoneExist() { return this.sceHprmGetHpDetect(); }

    @nativeFunction(0x71B5FB67, 150)
    @U32 sceHprmGetHpDetect() { return Number(Boolean(this.context.headphoneConnected)); }

    @nativeFunction(0x2BCEC83E, 150)
    @U32 sceHprmPeekLatch(@U32 address: number) {
        return this.writeLatch(address, false);
    }

    @nativeFunction(0x40D2F9F0, 150)
    @nativeFunction(0xF0AA1FB9, 371)
    @nativeFunction(0x8C728076, 372)
    @nativeFunction(0xA6E8D4F0, 395)
    @nativeFunction(0x605DEA7A, 503)
    @nativeFunction(0x5FC5E53B, 600)
    @nativeFunction(0xA3A87975, 631)
    @nativeFunction(0xE9B776BE, 660)
    @U32 sceHprmReadLatch(@U32 address: number) {
        return this.writeLatch(address, true);
    }

    private writeLatch(address: number, clear: boolean) {
        const memory = this.context.memory;
        if ((address & 3) || !memory.isValidRange(address, 16)) return 0;
        const latch = this.context.readHeadphoneRemoteLatch(clear);
        // The virtual remote uses the four-word order of the controller latch.
        memory.getPointerStream(address, 16)!.writeUInt32(latch?.make ?? 0).writeUInt32(latch?.break ?? 0)
            .writeUInt32(latch?.press ?? 0).writeUInt32(latch?.release ?? 0);
        return 0;
    }

    @nativeFunction(0x1910B327, 150)
    @U32 sceHprmPeekCurrentKey(@PTR output: Stream | null) {
        if (!output || output.available < 4) return SceKernelErrors.ERROR_INVALID_POINTER;
        output.writeUInt32(this.context.headphoneRemoteKeys);
        return 0;
    }
}

export class sceHprm_driver {
    constructor(private context: EmulatorContext) { }

    private get hprm() { return this.context.moduleManager.getByName('sceHprm').getInstance(sceHprm)!; }

    @nativeFunction(0xDFC57C88, 660)
    @I32 sceHprmRegisterCallback(@I32 slot: number, @I32 callbackId: number) {
        return this.hprm.sceHprmRegisterCallback(slot, callbackId);
    }

    @nativeFunction(0xEB0CFCCC, 660)
    @I32 sceHprmUnregisterCallback(@I32 slot: number) {
        return this.hprm.sceHprmUnregisterCallback(slot);
    }
}
