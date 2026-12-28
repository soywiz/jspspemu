import {EmulatorContext} from "../../emu/context";
import {I32, nativeFunction} from "../utils";
import {IoFileMgrForUser} from "./iofilemgr/IoFileMgrForUser";

export class StdioForUser {
    constructor(private context: EmulatorContext) { }

    @nativeFunction(0x172D316E, 150)
    @I32 sceKernelStdin() { return 0; }
    @nativeFunction(0xA6BAB2E9, 150)
    @I32 sceKernelStdout() { return 1; }
    @nativeFunction(0xF78BA90A, 150)
    @I32 sceKernelStderr() { return 2; }

    private get io() {
        return this.context.moduleManager.getByName('IoFileMgrForUser').getInstance(IoFileMgrForUser)!;
    }

    @nativeFunction(0x432D8F5C, 300)
    @I32 sceKernelRegisterStdoutPipe(@I32 pipe: number) {
        return this.io.registerOutputPipe(IoFileMgrForUser.STDOUT_ID, pipe);
    }

    @nativeFunction(0x6F797E03, 300)
    @I32 sceKernelRegisterStderrPipe(@I32 pipe: number) {
        return this.io.registerOutputPipe(IoFileMgrForUser.STDERR_ID, pipe);
    }
}
