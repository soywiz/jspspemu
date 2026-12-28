import {EmulatorContext} from "../../emu/context";
import type {Stream} from '../../global/stream';
import {formatPrintf, readPrintfWord} from '../printf';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, PTR, THREAD} from "../utils";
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

export class StdioForKernel {
    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xCAB439DF, 150)
    @I32 printf(@PTR format: Stream | null, @THREAD thread: Thread) {
        if (!format?.available) return -1;
        const state = thread.state;
        const result = formatPrintf(state.memory, format.readStringz(), index => readPrintfWord(state, index), 1, 0x100000);
        if (!result || result.count !== result.text.length) return -1;
        const io = this.context.moduleManager.getByName('IoFileMgrForUser').getInstance(IoFileMgrForUser)!;
        return io.writeFormattedStdout(thread, result.text.replace(/\n/g, '\r\n'), result.count);
    }
}
