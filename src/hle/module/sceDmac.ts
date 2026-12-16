import { SceKernelErrors } from '../SceKernelErrors';
import {PromiseFast} from "../../global/utils";
import {EmulatorContext} from "../../emu/context";
import {nativeFunction, U32} from "../utils";
import {registerStateCallback} from "../../global/state_callback";

export class sceDmac {
    private static readonly finishTransfer = registerStateCallback('dmac.finishTransfer', (
        {dmac, resolve}: {dmac: sceDmac, resolve: (value: number) => void},
    ) => {
        dmac.transfer = undefined;
        resolve(0);
    });
    private static readonly resumeCopy = registerStateCallback('dmac.resumeCopy', (
        {dmac, destination, source, size}: {dmac: sceDmac, destination: number, source: number, size: number},
    ) => PromiseFast.ensure(dmac.copy(destination, source, size, false)));
    private transfer?: PromiseFast<number>;

	constructor(private context: EmulatorContext) { }

	private copy(destination: number, source: number, size: number, tryOnly: boolean): number | PromiseFast<number> {
		if (!size) return SceKernelErrors.ERROR_INVALID_SIZE;
        const memory = this.context.memory;
		if (!memory.isValidAddress(destination) || !memory.isValidAddress(source)) return SceKernelErrors.ERROR_INVALID_POINTER;
        if (destination + size >= 0x80000000 || source + size >= 0x80000000) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        if (size > memory.availableAfterAddress(destination) || size > memory.availableAfterAddress(source)) {
            return SceKernelErrors.ERROR_INVALID_POINTER;
        }
        if (this.transfer) {
            if (tryOnly) return SceKernelErrors.ERROR_BUSY;
            return this.transfer.thenFast(sceDmac.resumeCopy({dmac: this, destination, source, size}));
        }
        memory.copy(source, destination, size);
        memory.invalidateDataRange.dispatch(destination, destination + size);
        if (size < 272) return 0;

        const microseconds = Math.floor(size / 236);
        this.transfer = new PromiseFast<number>(resolve => {
            this.context.threadManager.clock.schedule(microseconds, sceDmac.finishTransfer({dmac: this, resolve}));
        });
        return this.transfer;
	}

	@nativeFunction(0x617F3FE6, 150)
	@U32 sceDmacMemcpy(@U32 destination: number, @U32 source: number, @U32 size: number) {
		return this.copy(destination, source, size, false);
	}

	@nativeFunction(0xD97F94D8, 150)
    @U32 sceDmacTryMemcpy(@U32 destination: number, @U32 source: number, @U32 size: number) {
		return this.copy(destination, source, size, true);
	}
}
