import type {EmulatorContext} from '../../emu/context';
import {Psf} from '../../format/psf';
import {registerStateTypes} from '../../global/state_callback';
import {Stream} from '../../global/stream';
import type {Thread} from '../manager/thread';
import {SceKernelErrors} from '../SceKernelErrors';
import type {PspLanguages} from '../structs';
import {FileNotFoundError, VfsError} from '../vfs/errors';
import {FileOpenFlags} from '../vfs/vfs';

const sourcePath = 'disc0:/PSP_GAME/INSDIR/';
const chunkSize = 20 * 32768;
const resultOffset = 0x1c;
const progressOffset = 0x55c;

enum InstallStatus { None, Init, Running, Finished, Shutdown }

interface InstallMetadata {
    title: Uint8Array;
    savedataTitle: Uint8Array;
    detail: Uint8Array;
    parentalLevel: number;
}

export function validGameInstallName(name: string | undefined): name is string {
    return !!name && name !== '.' && name !== '..' && !/[\\/:\0]/.test(name);
}

export class GameDataInstall {
    private static readonly pending = new WeakMap<GameDataInstall, AbortController>();
    private static readonly confirmations = new WeakMap<GameDataInstall, AbortController>();
    private static readonly stagedFiles = new WeakMap<GameDataInstall, Uint8Array<ArrayBuffer>>();
    private confirmed = false;
    private state = InstallStatus.Init;
    private deadline = Infinity;
    private files: {name: string; size: number}[] = [];
    private index = 0;
    private offset = 0;
    private copied = 0;
    private total = 0;

    constructor(private context: EmulatorContext, private pointer: Stream, private mode: number,
        private directory: string, private name: string, private metadata: InstallMetadata,
        private language: PspLanguages, private swapButtons: boolean) { }

    get active() { return this.status !== InstallStatus.None; }

    get status() {
        if (this.context.threadManager.clock.microseconds < this.deadline) return this.state;
        if (this.state === InstallStatus.Init) this.state = InstallStatus.Running;
        if (this.state === InstallStatus.Shutdown && !GameDataInstall.pending.has(this)) this.state = InstallStatus.None;
        return this.state;
    }

    async prepare() {
        try {
            const source = await this.context.fileManager.openDirectoryAsync(sourcePath);
            this.files = source.childs.flatMap(({name, size, isDirectory}) =>
                !isDirectory && validGameInstallName(name) ? [{name, size}] : []);
            this.total = this.files.reduce((sum, file) => sum + file.size, 0);
        } catch { /* Missing or unreadable install data fails initialization. */ }
        if (this.state !== InstallStatus.Init) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        if (!this.total) {
            this.state = InstallStatus.None;
            return -1;
        }
        this.deadline = this.context.threadManager.clock.microseconds + 200000;
        this.writeProgress();
        return 0;
    }

    update(thread: Thread) {
        if (this.status !== InstallStatus.Running) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        const {pending, confirmations} = GameDataInstall;
        if (pending.has(this) || confirmations.has(this)) return 0;
        if (this.mode > 1) return this.finish(SceKernelErrors.ERROR_UTILITY_GAMEDATA_INVALID_MODE);
        if (!this.context.config.memoryStickInserted) return this.finish(SceKernelErrors.ERROR_UTILITY_GAMEDATA_MEMSTICK_REMOVED);
        if (!thread.state.insideInterrupt && (!thread.state.IC || !thread.manager.dispatchEnabled)) {
            return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        }
        const controller = new AbortController();
        const show = this.context.showSystemMessage;
        if (this.mode === 1 && !this.confirmed && show) {
            confirmations.set(this, controller);
            void Promise.resolve().then(() => !controller.signal.aborted && show('Install game data?', {
                yesNo: true, canCancel: true, language: this.language, swapButtons: this.swapButtons, signal: controller.signal,
            })).catch(() => null).then(answer => {
                if (controller.signal.aborted || this.context.threadManager.running === false) return;
                if (answer === true) this.confirmed = true;
                else if (answer !== undefined) this.finish(1);
            }).finally(() => confirmations.delete(this));
            return 0;
        }
        pending.set(this, controller);
        const update = this.copyChunk(controller.signal).catch(error => {
            if (controller.signal.aborted) return;
            const code = error instanceof VfsError ? error.code : SceKernelErrors.ERROR_ERRNO_IO_ERROR;
            this.finish(code === SceKernelErrors.ERROR_ERRNO_READ_ONLY ?
                SceKernelErrors.ERROR_UTILITY_GAMEDATA_MEMSTICK_WRITE_PROTECTED : code);
        }).finally(() => pending.delete(this)).then(() => 0);
        return thread.state.insideInterrupt ? 0 : update;
    }

    private async copyChunk(signal: AbortSignal) {
        const files = this.context.fileManager;
        const file = this.files[this.index];
        if (!file) {
            const data = await this.buildSfo();
            if (signal.aborted) return;
            await files.writeDirectoryAsync(this.directory, [{name: 'PARAM.SFO', data}]);
            if (!signal.aborted) this.finish(0);
            return;
        }

        if (this.index === 0 && this.offset === 0) {
            await files.mkdirAsync(this.directory).catch(error => {
                if (!(error instanceof VfsError) || error.code !== SceKernelErrors.ERROR_ERRNO_FILE_ALREADY_EXISTS) throw error;
            });
        }
        const nextOffset = Math.min(this.offset + chunkSize, file.size);
        const staged = GameDataInstall.stagedFiles;
        const buffer = staged.get(this);
        // A restored install can recover its staged prefix from the disc.
        const readOffset = buffer ? this.offset : 0;
        const length = nextOffset - readOffset;
        const input = await files.openAsync(sourcePath + file.name, FileOpenFlags.Read, 0);
        let data: ArrayBuffer;
        try { data = await input.entry.readChunkAsync(readOffset, length); }
        finally { input.close(); }
        if (signal.aborted) return;
        if (data.byteLength !== length) throw new VfsError(SceKernelErrors.ERROR_ERRNO_IO_ERROR, file.name);
        const complete = nextOffset === file.size;
        const bytes = buffer ?? (complete ? undefined : new Uint8Array(file.size));
        if (bytes) bytes.set(new Uint8Array(data), readOffset);
        if (complete) {
            // Memory Stick storage persists whole files. Commit a completed file once.
            const output = await files.openAsync(this.directory + '/' + file.name, FileOpenFlags.Write | FileOpenFlags.Create, 0o777);
            try {
                if (signal.aborted) return;
                const written = await output.entry.writeAllAsync(bytes?.buffer ?? data);
                if (written !== file.size) throw new VfsError(SceKernelErrors.ERROR_ERRNO_IO_ERROR, file.name);
            } finally { output.close(); }
            if (signal.aborted) return;
            staged.delete(this);
        } else {
            staged.set(this, bytes!);
        }
        this.copied += nextOffset - this.offset;
        this.offset = nextOffset;
        if (complete) {
            this.index++;
            this.offset = 0;
        }
        this.writeProgress();
    }

    private async buildSfo() {
        const path = this.directory + '/PARAM.SFO';
        const entry = await this.context.fileManager.openAsync(path, FileOpenFlags.Read, 0).catch(error => {
            if (error instanceof FileNotFoundError) return undefined;
            throw error;
        });
        const {metadata} = this;
        const fields = {
            CATEGORY: {value: 'MS', capacity: 4},
            PARENTAL_LEVEL: {value: metadata.parentalLevel},
            SAVEDATA_DETAIL: {value: metadata.detail, encodedText: true, capacity: 1024},
            SAVEDATA_DIRECTORY: {value: this.name, capacity: 64},
            SAVEDATA_TITLE: {value: metadata.savedataTitle, encodedText: true, capacity: 128},
            TITLE: {value: metadata.title, encodedText: true, capacity: 128},
        };
        if (entry) {
            try {
                if (entry.entry.size <= 1024 * 1024) {
                    const data = await entry.entry.readChunkAsync(0, entry.entry.size);
                    try {
                        const psf = Psf.fromStream(Stream.fromArrayBuffer(data));
                        if (psf.entries.reduce((size, field) => size + field.valueSizePad, 0) <= data.byteLength) {
                            return psf.encodeWith(fields);
                        }
                    } catch { /* Replace an invalid PARAM.SFO with the supplied metadata. */ }
                }
            } finally { entry.close(); }
        }
        return Psf.encode(fields);
    }

    private writeProgress() {
        this.pointer.sliceFrom(progressOffset).writeUInt32(Math.floor(this.copied * 100 / this.total));
    }

    private finish(result: number) {
        GameDataInstall.stagedFiles.delete(this);
        this.pointer.sliceFrom(resultOffset).writeInt32(result);
        if (result === 0) this.pointer.sliceFrom(progressOffset + 4).writeUInt32(this.index).writeUInt32(this.index);
        this.state = InstallStatus.Finished;
        return 0;
    }

    abort() {
        const status = this.status;
        if (status === InstallStatus.None || status === InstallStatus.Shutdown) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        GameDataInstall.pending.get(this)?.abort();
        GameDataInstall.confirmations.get(this)?.abort();
        GameDataInstall.confirmations.delete(this);
        this.finish(1);
        return this.shutdown();
    }

    shutdown() {
        if (this.status !== InstallStatus.Finished) return SceKernelErrors.ERROR_UTILITY_INVALID_STATUS;
        this.state = InstallStatus.Shutdown;
        this.deadline = this.context.threadManager.clock.microseconds + 2000;
        return 0;
    }
}

registerStateTypes('hle.utility.install', {GameDataInstall});
