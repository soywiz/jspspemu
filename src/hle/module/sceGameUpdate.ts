import type {EmulatorContext} from '../../emu/context';
import {gameUpdateVersion, readLatestGameUpdate} from '../../format/psp_game_update';
import {AcceptCallbacks, Compensate, WaitingThreadInfo} from '../../global/utils';
import {SceKernelErrors as Errors} from '../SceKernelErrors';
import type {Thread} from '../manager/thread';
import {I32, nativeFunction, THREAD, U32} from '../utils';
import {sceHttp} from './sceHttp';

const resultSize = 16;
const manifestLimit = 64 * 1024;
const manifestTimeout = 20_000_000;
const manifestHost = 'a0.ww.np.dl.playstation.net';

const enum GameUpdateError {
    NotInitialized = 0x80560001,
    AlreadyInitialized = 0x80560002,
    InvalidArgument = 0x80560003,
    HttpOutOfMemory = 0x80560004,
    HttpConnection = 0x80560006,
    HttpBadResponse = 0x80560008,
    ParserFailed = 0x80560009,
    Busy = 0x8056000B,
    Aborted = 0x8056000C,
}

interface UpdateCheck {
    cancel: () => void;
    aborted: boolean;
}

// Host transport state stays outside snapshots, just as in sceHttp.
const checks = new WeakMap<sceGameUpdate, UpdateCheck>();

export class sceGameUpdate {
    private initialized = false;

    constructor(private readonly context: EmulatorContext) { }

    @nativeFunction(0xCBE69FB3, 150, {preferGuestExport: true})
    @I32 sceGameUpdateInit(@I32 mode: number) {
        if (this.initialized) return GameUpdateError.AlreadyInitialized;
        if (mode !== 0) return GameUpdateError.InvalidArgument;
        this.initialized = true;
        return 0;
    }

    @nativeFunction(0x596AD78C, 150, {preferGuestExport: true})
    @I32 sceGameUpdateRun(@U32 output: number, @THREAD thread: Thread) {
        if (!this.initialized) return GameUpdateError.NotInitialized;
        if (checks.has(this)) return GameUpdateError.Busy;
        const {memory, gameParameters} = this.context;
        if ((output & 3) || !memory.isValidRange(output, resultSize) || memory.lwu(output) !== resultSize) {
            return GameUpdateError.InvalidArgument;
        }
        if (!gameParameters || !/^[A-Z]{4}\d{5}$/.test(gameParameters.product)) return GameUpdateError.InvalidArgument;
        const title = gameParameters.product;
        const installed = gameUpdateVersion(gameParameters.appVersion);
        const url = new URL(`https://${manifestHost}/tpl/np/${title}/${title}-ver.xml`);
        const http = this.context.moduleManager.getByName('sceHttp').getInstance(sceHttp)!;
        const request = http.getPublicResourceResponse(url, 'PSP', manifestLimit, manifestTimeout, thread);
        if (typeof request === 'number') {
            return request === Errors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT ? request : GameUpdateError.HttpConnection;
        }

        const check: UpdateCheck = {
            aborted: false,
            cancel: () => {
                if (check.aborted) return;
                check.aborted = true;
                request.cancel();
            },
        };
        checks.set(this, check);
        const completion = request.response.then(result => {
            if (check.aborted) return GameUpdateError.Aborted;
            if ('error' in result) {
                if (result.error === Errors.ERROR_HTTP_NO_MEMORY) return GameUpdateError.HttpOutOfMemory;
                if (result.error === Errors.ERROR_HTTP_BAD_RESPONSE) return GameUpdateError.HttpBadResponse;
                return GameUpdateError.HttpConnection;
            }
            if (result.status !== 200 || !result.bytes) return GameUpdateError.HttpBadResponse;
            const latest = readLatestGameUpdate(new TextDecoder().decode(result.bytes), title);
            if (latest === undefined) return GameUpdateError.ParserFailed;
            if (latest !== 0 && (installed === undefined || latest > installed)) return Errors.ERROR_NOT_SUPPORTED;

            memory.memset(output + 4, 0, resultSize - 4);
            return 0;
        }).finally(() => checks.delete(this));
        return new WaitingThreadInfo('sceGameUpdateRun', request.owner, completion, AcceptCallbacks.NO, Compensate.NO, check.cancel);
    }

    @nativeFunction(0x5F5D98A6, 150, {preferGuestExport: true})
    @I32 sceGameUpdateAbort() {
        if (!this.initialized) return GameUpdateError.NotInitialized;
        checks.get(this)?.cancel();
        return 0;
    }

    @nativeFunction(0xBB4B68DE, 150, {preferGuestExport: true})
    @I32 sceGameUpdateTerm() {
        if (!this.initialized) return GameUpdateError.NotInitialized;
        if (checks.has(this)) return GameUpdateError.Busy;
        this.initialized = false;
        return 0;
    }
}
