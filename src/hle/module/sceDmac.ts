import { SceKernelErrors } from '../SceKernelErrors';
import {Memory} from '../../core/memory';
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
        {dmac, destination, source, size, kernel}: {dmac: sceDmac, destination: number, source: number, size: number, kernel?: boolean},
    ) => PromiseFast.ensure(dmac.copy(destination, source, size, false, kernel)));
    private transfer?: PromiseFast<number>;

	constructor(private context: EmulatorContext) { }

	private copy(destination: number, source: number, size: number, tryOnly: boolean, kernel = false): number | PromiseFast<number> {
		if (!size) return SceKernelErrors.ERROR_INVALID_SIZE;
        const memory = this.context.memory;
		if (!memory.isValidAddress(destination) || !memory.isValidAddress(source)) return SceKernelErrors.ERROR_INVALID_POINTER;
        if (!kernel && (destination + size >= 0x80000000 || source + size >= 0x80000000)) return SceKernelErrors.ERROR_PRIV_REQUIRED;
        if (size > memory.availableAfterAddress(destination) || size > memory.availableAfterAddress(source)) {
            return SceKernelErrors.ERROR_INVALID_POINTER;
        }
        if (this.transfer) {
            if (tryOnly) return SceKernelErrors.ERROR_BUSY;
            return this.transfer.thenFast(sceDmac.resumeCopy({dmac: this, destination, source, size, kernel}));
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

	copyFromKernel(destination: number, source: number, size: number) {
		return this.copy(destination, source, size, false, true);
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

export class sceDmacplus_driver {
    constructor(private context: EmulatorContext) {}

    @nativeFunction(0xC7D33466, 150)
    @nativeFunction(0x558CDFAB, 620)
    @nativeFunction(0x70DB6434, 635)
    @nativeFunction(0x2C5FC1E3, 660)
    @U32 sceDmacplusSc128Memcpy(@U32 destination: number, @U32 source: number, @U32 size: number) {
        const dma = this.context.moduleManager.getByName('sceDmac').getInstance(sceDmac)!;
        return dma.copyFromKernel(destination, source, size);
    }

    @nativeFunction(0x3438DA0B, 150)
    @nativeFunction(0x282CA0D7, 660)
    @U32 sceDmacplusSc2MeLLI(@U32 address: number) {
        const {memory, mediaEngine} = this.context;
        const invalid = SceKernelErrors.ERROR_KERNEL_DMAC_INVALID_ARGUMENT;
        if (!address) return invalid;
        const seen = new Set<number>();
        const transfers: {source: number, destination: number, length: number}[] = [];
        while (address) {
            const physical = address & Memory.MASK;
            if ((address & 3) || seen.has(physical) || !memory.isValidRange(address, 16)) return invalid;
            seen.add(physical);
            const source = memory.lwu(address), destination = memory.lwu(address + 4);
            const next = memory.lwu(address + 8), attributes = memory.lwu(address + 12);
            const byteCopy = (attributes & 0x02000000) !== 0;
            if (((attributes >>> 12) & 7) !== 1 || ((attributes >>> 15) & 7) !== 1) return invalid;
            if (!byteCopy && (attributes & 0x0C000000) !== 0x0C000000) return invalid;
            const units = attributes & 0xFFF;
            const shift = byteCopy ? 0 : Math.min((attributes >>> 18) & 7, (attributes >>> 21) & 7);
            const length = units << shift;
            if (!length || !memory.isValidRange(source, length) || !mediaEngine.isLocalRamRange(destination, length)) return invalid;
            transfers.push({source, destination, length});
            address = next;
        }
        for (const {source, destination, length} of transfers) mediaEngine.writeLocalRam(destination, memory.readBytes(source, length));
        return 0;
    }
}
