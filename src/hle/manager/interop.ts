import {CpuSpecialAddresses, CpuState} from "../../core/cpu/cpu_core";
import {CpuExecutor} from "../../core/cpu/cpu_executor";

export class Interop {
	execute(state: CpuState, address: number, gprArray: number[], gp?: number) {
		return state.preserveRegisters(() => {
			state.setRA(CpuSpecialAddresses.EXIT_INTERRUPT);
			if (gp !== undefined) state.setGPR(28, gp);
			for (let n = 0; n < gprArray.length; n++) {
				state.setGPR(4 + n, gprArray[n]);
			}

			state.setPC(address);
			CpuExecutor.executeAtPCAsync(state);
			return state.V0;
		});
	}
}
