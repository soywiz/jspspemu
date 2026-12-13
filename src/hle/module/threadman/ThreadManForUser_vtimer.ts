import {CpuState} from "../../../core/cpu/cpu_core";
import {EmulatorContext} from "../../../emu/context";
import {Integer64} from "../../../global/int64";
import {Stream} from "../../../global/stream";
import {SceKernelErrors} from "../../SceKernelErrors";
import {CPUSTATE, I32, I64, nativeFunction, PTR, STRING, U32} from "../../utils";

const invalidTime = Integer64.fromInt(-1);

export class ThreadManForUser {
    constructor(private context: EmulatorContext) { }

    private get timers() { return this.context.threadManager.vtimers; }

    @nativeFunction(0x20FFF560, 150, {disableInsideInterrupt: true})
    @I32 sceKernelCreateVTimer(@STRING name: string | null, @U32 _options: number) {
        return this.timers.create(name);
    }

    @nativeFunction(0x328F9E52, 150, {disableInsideInterrupt: true})
    @I32 sceKernelDeleteVTimer(@I32 id: number) {
        return this.timers.delete(id);
    }

    @nativeFunction(0xC68D9437, 150)
    @I32 sceKernelStartVTimer(@I32 id: number) {
        return this.timers.start(id);
    }

    @nativeFunction(0xD0AEEE87, 150)
    @I32 sceKernelStopVTimer(@I32 id: number) {
        return this.timers.stop(id);
    }

    @nativeFunction(0xB3A59970, 150)
    @I32 sceKernelGetVTimerBase(@I32 id: number, @PTR output: Stream | null) {
        return this.writeTime(id, output, true);
    }

    @nativeFunction(0xB7C18B77, 150)
    @I64 sceKernelGetVTimerBaseWide(@I32 id: number) {
        return this.timers.getTime(id, true) ?? invalidTime;
    }

    @nativeFunction(0x034A921F, 150)
    @I32 sceKernelGetVTimerTime(@I32 id: number, @PTR output: Stream | null) {
        return this.writeTime(id, output, false);
    }

    @nativeFunction(0xC0B3FFD2, 150)
    @I64 sceKernelGetVTimerTimeWide(@I32 id: number) {
        return this.timers.getTime(id, false) ?? invalidTime;
    }

    private writeTime(id: number, output: Stream | null, base: boolean) {
        const time = this.timers.getTime(id, base);
        if (!time) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VTIMER;
        if (output && output.available >= 8) output.writeInt64(time);
        return 0;
    }

    @nativeFunction(0x542AD630, 150)
    @I32 sceKernelSetVTimerTime(@I32 id: number, @PTR time: Stream | null) {
        if (!time || time.available < 8) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const previous = this.timers.setTime(id, time.clone().readInt64());
        if (!previous) return SceKernelErrors.ERROR_KERNEL_NOT_FOUND_VTIMER;
        time.writeInt64(previous);
        return 0;
    }

    @nativeFunction(0xFB6425C3, 150)
    @I64 sceKernelSetVTimerTimeWide(@I32 id: number, @I64 time: Integer64, @CPUSTATE state: CpuState) {
        if (state.insideInterrupt) return invalidTime;
        return this.timers.setTime(id, time) ?? invalidTime;
    }

    @nativeFunction(0xD8B299AE, 150)
    @I32 sceKernelSetVTimerHandler(@I32 id: number, @PTR time: Stream | null, @U32 address: number,
        @U32 common: number, @CPUSTATE state: CpuState) {
        const schedule = time && time.available >= 8 ? time.readInt64() : Integer64.ZERO;
        return this.timers.setHandler(id, schedule, address, common, state.GP, false);
    }

    @nativeFunction(0x53B00E9A, 150)
    @I32 sceKernelSetVTimerHandlerWide(@I32 id: number, @I64 schedule: Integer64, @U32 address: number,
        @U32 common: number, @CPUSTATE state: CpuState) {
        return this.timers.setHandler(id, schedule, address, common, state.GP, true);
    }

    @nativeFunction(0xD2D615EF, 150)
    @I32 sceKernelCancelVTimerHandler(@I32 id: number) {
        return this.timers.cancelHandler(id);
    }

    @nativeFunction(0x5F32BEAA, 150)
    @I32 sceKernelReferVTimerStatus(@I32 id: number, @PTR output: Stream | null) {
        return this.timers.refer(id, output);
    }
}
