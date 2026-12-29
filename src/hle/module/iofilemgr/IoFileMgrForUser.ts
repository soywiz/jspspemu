import {AcceptCallbacks, logger, PromiseFast, setToString, sprintf, UidCollection} from "../../../global/utils";
import {Stream} from "../../../global/stream";
import {Integer64} from "../../../global/int64";
import {SECTOR_SIZE} from "../../../format/iso";
import {SceKernelErrors} from "../../SceKernelErrors";
import {EmulatorContext} from "../../../emu/context";
import {I32, I64, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";
import {HleDirectory, HleFile, Uri} from "../../manager/file";
import type {Device} from "../../manager/file";
import {MemoryPartition, OutOfMemoryError} from "../../manager/memory";
import {deviceSyncCommand, FileMode, FileOpenFlags, VfsEntry, VfsStat} from "../../vfs/vfs";
import {VfsError} from "../../vfs/errors";
import {PgdVfsFile} from "../../vfs/vfs_pgd";
import {Thread} from "../../manager/thread";
import {HleIoDirent, IOFileModes, SceIoStat, ScePspDateTime, SeekAnchor} from "../../structs";
import {AsyncIo} from './async_io';
import type {FileOperation} from './async_io';
import type {Callback, CallbackManager} from '../../manager/callback';
import {registerStateCallback, registerStateTypes} from "../../../global/state_callback";

//const console = logger.named('module.IoFileMgrForUser');
const log = logger.named('module.IoFileMgrForUser');
const UMD_BYTES_PER_US = 4.2;
const UMD_SECTOR_SEEK = 0x01F100A6;
const UMD_SECTOR_READ = 0x01F30003;
const UMD_SEEK_US = 15_100;
const enum IoDeviceType { Block = 4, FileSystem = 0x10 }

const enum DriverFunction { Init, Exit, Open, Close, Read, Write, Devctl = 20, Cancel = 21 }
const guestFileArgumentSize = 32;

interface GuestIoDriver {
    argument: MemoryPartition;
    type: number;
    gp: number;
    users: number;
}

class GuestIoFile extends VfsEntry {
    busy = false;

    constructor(readonly driver: GuestIoDriver, readonly argument: MemoryPartition) { super(); }
}

export class IoFileMgrForUser {
    private static readonly registerOpen = registerStateCallback('io.registerOpen', ({io, file}: {io: AsyncIo, file: HleFile}) => io.register(file));
    private static readonly cancelOpen = registerStateCallback('io.cancelOpen', (file: HleFile) => file.close());
    private static readonly finishRead = registerStateCallback('io.finishRead', (
        {module, file, pointer, offset, data}: {module: IoFileMgrForUser, file: HleFile, pointer: number, offset: number, data: ArrayBuffer},
    ) => module.finishRead(file, pointer, offset, data));
    private static readonly publishRead = registerStateCallback('io.publishRead', (
        {resolve, result}: {resolve: (result: number) => void, result: number},
    ) => resolve(result));
    private static readonly missingCwd = registerStateCallback('io.missingCwd', (_unused: undefined, operation: FileOperation) => {
        operation.closeOnCollect = true;
        return Integer64.fromInt(SceKernelErrors.ERROR_KERNEL_NOCWD | 0);
    });
    private static readonly openAsyncOperation = registerStateCallback('io.openAsyncOperation', (
        {module, path, flags, mode, thread, file, id, device}: {module: IoFileMgrForUser, path: string, flags: FileOpenFlags,
            mode: FileMode, thread: Thread, file: HleFile, id: number, device?: Device}, operation: FileOperation,
    ) => PromiseFast.resolve().thenFast(() => module.context.fileManager.openAsync(path, flags, mode, device)).thenFast(opened => {
        if (!thread.manager.running) opened.close();
        else file.entry = opened.entry;
        return Integer64.fromInt(id);
    }, error => {
        operation.closeOnCollect = true;
        return Integer64.fromInt(module.pathError(error) | 0);
    }));
    private static readonly closeAsyncOperation = registerStateCallback('io.closeAsyncOperation', (_unused: undefined) => Integer64.ZERO);
    private static readonly readAsyncOperation = registerStateCallback('io.readAsyncOperation', (
        {module, thread, file, address, length}: {module: IoFileMgrForUser, thread: Thread, file: HleFile, address: number, length: number},
    ) => {
        if (!length) return Integer64.ZERO;
        const offset = file.cursor;
        return file.entry.readChunkAsync(offset, length).thenFast(data => {
            if (thread.manager.running) module.context.memory.writeBytes(address, data);
            file.cursor = offset + data.byteLength;
            return Integer64.fromInt(data.byteLength / file.entry.blockSize);
        });
    });
    private static readonly writeAsyncOperation = registerStateCallback('io.writeAsyncOperation', (
        {module, file, address, length}: {module: IoFileMgrForUser, file: HleFile, address: number, length: number},
    ) => {
        if (!length) return Integer64.ZERO;
        const data = module.context.memory.readArrayBuffer(address, length);
        return module.write(file, data).thenFast(result => Integer64.fromInt(result | 0));
    });
    private static readonly seekAsyncOperation = registerStateCallback('io.seekAsyncOperation', (
        {module, file, offset, whence, sectorIoctl}: {module: IoFileMgrForUser, file: HleFile, offset: number, whence: SeekAnchor, sectorIoctl?: boolean},
    ) => Integer64.fromNumber(module.seekFile(file, offset, whence, sectorIoctl)));
    private static readonly notifyAsyncCompletion = registerStateCallback('io.notifyAsyncCompletion', (
        {callbacks, callback, id, argument}: {callbacks: CallbackManager, callback: Callback, id: number, argument: number},
    ) => {
        if (callbacks.get(id) === callback) callbacks.notify(id, argument);
    });

	constructor(private context: EmulatorContext) { }

    private readonly guestDrivers = new Map<string, GuestIoDriver>();

    @nativeFunction(0x8E982A74, 150)
    @I32 sceIoAddDrv(@U32 address: number, @THREAD thread: Thread) {
        const memory = this.context.memory;
        if (!memory.isValidAddress(address) || memory.availableAfterAddress(address) < 20) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const nameAddress = memory.readUInt32(address);
        if (!memory.isValidAddress(nameAddress)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const nameLength = Math.min(32, memory.availableAfterAddress(nameAddress));
        const name = memory.getPointerStream(nameAddress, nameLength)!.readStringz(nameLength).toLowerCase();
        const functions = memory.readUInt32(address + 16);
        if (!name || !memory.isValidAddress(functions) || memory.availableAfterAddress(functions) < 24) {
            return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        }
        if (this.guestDrivers.has(name)) return SceKernelErrors.ERROR_ERRNO_FILE_ALREADY_EXISTS;
        const argument = this.allocateDriverArg(12);
        if (!argument) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
        memory.writeInt32(argument.low, address);
        const driver = {argument, type: memory.readUInt32(address + 4), gp: thread.state.GP, users: 1};
        this.guestDrivers.set(name, driver);
        return this.callDriver(thread, driver, DriverFunction.Init, [argument.low], () => {
            driver.users--;
            return 0;
        });
    }

    @nativeFunction(0xC7F35804, 150)
    @I32 sceIoDelDrv(@STRING name: string | null, @THREAD thread: Thread) {
        const key = name?.toLowerCase() ?? '';
        const driver = this.guestDrivers.get(key);
        if (!driver) return SceKernelErrors.ERROR_KERNEL_NO_SUCH_DEVICE;
        if (driver.users) return SceKernelErrors.ERROR_ERRNO_DEVICE_BUSY;
        this.guestDrivers.delete(key);
        return this.callDriver(thread, driver, DriverFunction.Exit, [driver.argument.low], () => {
            driver.argument.deallocate();
            return 0;
        });
    }

    findGuestDriverDescriptor(key: string) {
        const driver = this.guestDrivers.get(key);
        return driver ? this.context.memory.readUInt32(driver.argument.low) : 0;
    }

    private allocateDriverArg(size: number) {
        try {
            const argument = this.context.memoryManager.kernelPartition.allocateLow(size, 'I/O driver argument', 8);
            this.context.memory.memset(argument.low, 0, argument.size);
            return argument;
        } catch (error) {
            if (error instanceof OutOfMemoryError) return;
            throw error;
        }
    }

    private callDriver(thread: Thread, driver: GuestIoDriver, operation: DriverFunction, args: number[], finish = (result: number) => result) {
        const memory = this.context.memory;
        const descriptor = memory.readUInt32(driver.argument.low);
        const functions = memory.isValidRange(descriptor, 20) ? memory.readUInt32(descriptor + 16) : 0;
        const slot = functions + operation * 4;
        const callback = functions && memory.isValidRange(slot, 4) ? memory.readUInt32(slot) : 0;
        if (!callback || !memory.isValidAddress(callback)) return finish(SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_OPERATION | 0);
        return thread.state.continueAfterSyscall(() => {
            thread.beginCallback(callback, args, result => { thread.state.V0 = finish(result); });
            thread.state.GP = driver.gp;
        });
    }

    private callGuestFile(thread: Thread, entry: GuestIoFile, operation: DriverFunction, args: number[], finish = (result: number) => result) {
        if (entry.busy) return SceKernelErrors.ERROR_KERNEL_ASYNC_BUSY;
        entry.busy = true;
        return this.callDriver(thread, entry.driver, operation, [entry.argument.low, ...args], result => {
            entry.busy = false;
            return finish(result);
        });
    }

    private guestDevice(name: string) {
        const device = /^(.+?)(\d*)$/.exec(name.toLowerCase());
        const driver = device && this.guestDrivers.get(device[1]);
        if (driver) return {driver, unit: Number(device[2])};
    }

    private openGuestDriver(thread: Thread, uri: Uri, flags: FileOpenFlags, mode: FileMode) {
        const device = this.guestDevice(uri.device);
        if (!device) return;
        const {driver, unit} = device;
        const memory = this.context.memory;
        const path = uri.pathWithoutDevice.replace(/^\//, '');
        const argument = this.allocateDriverArg(guestFileArgumentSize + path.length + 1);
        if (!argument) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
        // The path is passed through the RAM alias accessible to the driver caller.
        const pathAddress = (argument.low + guestFileArgumentSize) & 0x1FFFFFFF;
        memory.getPointerStream(argument.low, guestFileArgumentSize)!.writeUInt32(flags).writeUInt32(unit)
            .writeUInt32(driver.argument.low).writeUInt32(driver.type);
        memory.getPointerStream(pathAddress, path.length + 1)!.writeStringz(path);
        driver.users++;
        return this.callDriver(thread, driver, DriverFunction.Open, [argument.low, pathAddress, flags, mode], result => {
            if (result < 0) {
                driver.users--;
                argument.deallocate();
                return result;
            }
            const count = driver.argument.low + 8;
            memory.writeInt32(count, memory.readUInt32(count) + 1);
            return this.asyncIo.register(new HleFile(new GuestIoFile(driver, argument), flags));
        });
    }

    private guestDeviceControl(thread: Thread, name: string, command: number,
        buffers: [inputPointer: number, inputLength: number, outputPointer: number, outputLength: number], syncFlag?: number) {
        const uri = new Uri(name);
        const device = this.guestDevice(uri.device);
        if (!device) return;
        const [input, inputLength, output, outputLength] = buffers;
        const error = (inputLength ? this.bufferError(input, inputLength) : 0) ||
            (outputLength ? this.bufferError(output, outputLength) : 0);
        if (error) return error;

        const {driver, unit} = device;
        const {memory} = this.context;
        const path = (uri.pathWithoutDevice ?? '').replace(/^\//, '');
        const argument = this.allocateDriverArg(guestFileArgumentSize + 4 + path.length + 1);
        if (!argument) return SceKernelErrors.ERROR_KERNEL_NO_MEMORY;
        const flagAddress = (argument.low + guestFileArgumentSize) & 0x1FFFFFFF;
        const pathAddress = flagAddress + 4;
        memory.getPointerStream(argument.low, guestFileArgumentSize)!.writeUInt32(0x01000000).writeUInt32(unit)
            .writeUInt32(driver.argument.low).writeUInt32(driver.type);
        memory.getPointerStream(pathAddress, path.length + 1)!.writeStringz(path);
        if (syncFlag !== undefined) memory.writeInt32(flagAddress, syncFlag);
        const args = syncFlag === undefined ? buffers : [flagAddress, 4, 0, 0];
        driver.users++;
        return this.callDriver(thread, driver, DriverFunction.Devctl, [argument.low, pathAddress, command, ...args], result => {
            driver.users--;
            argument.deallocate();
            return result;
        });
    }

	@nativeFunction(0x54F5FB11, 150)
	@U32 sceIoDevctl(@STRING deviceName: string, @U32 command: number, @U32 inputPointer: number, @I32 inputLength: number,
        @U32 outputPointer: number, @I32 outputLength: number, @THREAD thread?: Thread) {
        if (thread && deviceName) {
            const result = this.guestDeviceControl(thread, deviceName, command, [inputPointer, inputLength, outputPointer, outputLength]);
            if (result !== undefined) return result;
        }
        const input = this.deviceBuffer(inputPointer, inputLength);
		const output = this.deviceBuffer(outputPointer, outputLength);
        return this.deviceControl(deviceName, command, input, output);
	}

    private deviceControl(deviceName: string | null, command: number, input: Stream | null, output: Stream | null) {
        if (!deviceName) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        try {
            return this.context.fileManager.devctlAsync(deviceName, command, input, output);
        } catch (error) {
            return this.pathError(error);
        }
    }

    @nativeFunction(0x63632449, 150)
    @I32 sceIoIoctl(@I32 fd: number, @U32 command: number, @U32 inputPointer: number, @I32 inputLength: number,
        @U32 outputPointer: number, @I32 outputLength: number, @THREAD thread: Thread) {
        return this.dispatchIoctl(fd, command, inputPointer, inputLength, outputPointer, outputLength, thread, false);
    }

    @nativeFunction(0xE95A012B, 150)
    @I32 sceIoIoctlAsync(@I32 fd: number, @U32 command: number, @U32 inputPointer: number, @I32 inputLength: number,
        @U32 outputPointer: number, @I32 outputLength: number, @THREAD thread: Thread) {
        return this.dispatchIoctl(fd, command, inputPointer, inputLength, outputPointer, outputLength, thread, true);
    }

    private dispatchIoctl(fd: number, command: number, inputPointer: number, inputLength: number,
        outputPointer: number, outputLength: number, thread: Thread, asynchronous: boolean) {
        const file = this.getFileById(fd);
        if (!file) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        if (this.asyncIo.busy(file)) return SceKernelErrors.ERROR_KERNEL_ASYNC_BUSY;
        if (file.onUmd && file.entry.blockSize === SECTOR_SIZE) {
            if (command === UMD_SECTOR_SEEK) {
                // Some callers declare just the first word of the 16-byte seek packet.
                const packet = inputLength >= 4 && this.deviceBuffer(inputPointer, 16);
                if (!packet) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
                const offset = packet.readInt64().getNumber();
                const whence = packet.skipThis(4).readUInt32();
                if (asynchronous) return this.asyncIo.start(fd, file, thread, UMD_SEEK_US,
                    IoFileMgrForUser.seekAsyncOperation({module: this, file, offset, whence, sectorIoctl: true}));
                const error = this.waitError(thread);
                if (error) return error;
                const result = this.seekFile(file, offset, whence, true);
                return result < 0 ? result >>> 0 : thread.delay(UMD_SEEK_US, AcceptCallbacks.NO);
            }
            if (command === UMD_SECTOR_READ) {
                // Both lengths describing the transfer are in sectors. Check the actual RAM span in bytes.
                const count = inputLength >= 4 && this.deviceBuffer(inputPointer, 4)?.readUInt32();
                if (!count || count > outputLength || this.bufferError(outputPointer, this.readByteLength(file, count))) {
                    return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
                }
                return asynchronous ? this.sceIoReadAsync(thread, fd, outputPointer, count)
                    : this.sceIoRead(fd, outputPointer, count, thread);
            }
        }
        const input = this.deviceBuffer(inputPointer, inputLength);
        const output = this.deviceBuffer(outputPointer, outputLength);
        if (!asynchronous) {
            const result = this.ioctl(file, command, input, output);
            return result instanceof PromiseFast ? result.catch(error => this.pathError(error)) : result;
        }
        return this.asyncIo.start(fd, file, thread, 100, () => {
            const result = this.ioctl(file, command, input, output);
            return result instanceof PromiseFast ? result.thenFast(value => Integer64.fromInt(value)) : Integer64.fromInt(result);
        });
    }

    private ioctl(file: HleFile, command: number, input: Stream | null, output: Stream | null) {
        // The game supplies its PGD key before reading encrypted data from a file.
        if (command === 0x04100001) {
            if (input?.available !== 16) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
            return PgdVfsFile.open(file.entry, input.readBytes(16).slice()).thenFast(entry => {
                file.entry = entry;
                file.cursor = 0;
                return 0;
            });
        }
        if (command === 0x04100010) return file.entry.size;
        return file.entry.ioctl(command, input, output, file.cursor);
    }

    private deviceBuffer(pointer: number, length: number) {
        return this.bufferError(pointer, length) ? null : this.context.memory.getPointerStream(pointer, length);
    }

    static STDIN_ID = 0
    static STDOUT_ID = 1
    static STDERR_ID = 2
	fileUids = new UidCollection<HleFile>(3);
	private readonly asyncIo = new AsyncIo(this.context, this.fileUids);
    private stdioPipes?: Map<number, number>;

	directoryUids = new UidCollection<HleDirectory>(1);

	hasFileById(id:number):boolean { return this.fileUids.has(id); }
	getFileById(id:number):HleFile { return this.fileUids.get(id); }

    registerOutputPipe(fileId: number, pipe: number) {
        if (pipe < 0) {
            this.stdioPipes?.delete(fileId);
        } else {
            if (!this.context.threadManager.messagePipes.has(pipe)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
            (this.stdioPipes ??= new Map()).set(fileId, pipe);
        }
        return 0;
    }

    writeFormattedStdout(thread: Thread, text: string, count: number) {
        if (!count) return 0;
        const pipe = this.stdioPipes?.get(IoFileMgrForUser.STDOUT_ID);
        if (pipe !== undefined) {
            const bytes = Uint8Array.from(text, char => char.charCodeAt(0));
            return this.context.threadManager.messagePipes.writeGeneratedStream(thread, pipe, bytes, count);
        }
        log.debug('STD[1]', text);
        this.context.onStdout.dispatch(text);
        return count;
    }

    @nativeFunction(0x08BD7374, 150, {disableInsideInterrupt: true})
    @U32 sceIoGetDevType(@I32 id: number) {
        const file = this.fileUids.get(id);
        if (file) {
            if (file.entry instanceof GuestIoFile) return file.entry.driver.type;
            if (file.device === 'umd0' || file.device === 'umd1' || file.entry.blockSize > 1) return IoDeviceType.Block;
            return IoDeviceType.FileSystem;
        }
        if ((id >= IoFileMgrForUser.STDIN_ID && id <= IoFileMgrForUser.STDERR_ID) || this.directoryUids.has(id)) {
            return IoDeviceType.FileSystem;
        }
        return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
    }

    @nativeFunction(0x5C2BE2CC, 150, {disableInsideInterrupt: true})
    @U32 sceIoGetFdList(@U32 output: number, @I32 capacity: number, @U32 total: number) {
        if (capacity < 0) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_SIZE;
        const memory = this.context.memory;
        if ((capacity && (!output || (output & 3) || !memory.isValidRange(output, capacity * 4))) ||
            (total && ((total & 3) || !memory.isValidRange(total, 4)))) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const descriptors = new Set([IoFileMgrForUser.STDIN_ID, IoFileMgrForUser.STDOUT_ID, IoFileMgrForUser.STDERR_ID]);
        for (const [id] of this.fileUids.entries()) descriptors.add(id);
        for (const [id] of this.directoryUids.entries()) descriptors.add(id);
        let written = 0;
        for (const id of descriptors) {
            if (written === capacity) break;
            memory.sw(output + written * 4, id);
            written++;
        }
        if (total) memory.sw(total, descriptors.size);
        return written;
    }

    @nativeFunction(0xE8BC6571, 150, {disableInsideInterrupt: true})
    @U32 sceIoCancel(@I32 id: number, @THREAD thread: Thread) {
        const file = this.fileUids.get(id);
        if (file?.entry instanceof GuestIoFile) {
            const {driver, argument} = file.entry;
            return this.callDriver(thread, driver, DriverFunction.Cancel, [argument.low], result => Math.min(result, 0));
        }
        if (file || this.directoryUids.has(id) || (id >= IoFileMgrForUser.STDIN_ID && id <= IoFileMgrForUser.STDERR_ID)) {
            return SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_OPERATION;
        }
        return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
    }

	@nativeFunction(0x109F50BC, 150)
	@I32 sceIoOpen(@STRING filename: string, @I32 flags: FileOpenFlags, @I32 mode: FileMode, @THREAD thread: Thread) {
        if (!filename) return SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
        const files = this.context.fileManager;
        const uri = files.resolveGuestPath(filename, thread.workingDirectory);
        const waitError = this.waitError(thread);
        if (waitError) {
            return uri?.device.toLowerCase() === 'host0' && waitError === SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT ? -1 : waitError;
        }
        if (!uri) return SceKernelErrors.ERROR_KERNEL_NOCWD;
        const guest = this.openGuestDriver(thread, uri, flags, mode);
        if (guest !== undefined) return guest;
        let device: Device;
        let file: HleFile | undefined;
        try {
            device = files.getDevice(uri.device);
            file = files.openImmediate(uri.path, flags, mode, device);
        } catch (error) {
            return this.pathError(error);
        }
		if (file?.onMemoryStick) {
            return thread.runDeviceWork('sceIoOpen', 6050, 2950, IoFileMgrForUser.registerOpen({io: this.asyncIo, file}),
                IoFileMgrForUser.cancelOpen(file));
        }
        if (file) return this.asyncIo.register(file);
		return this.openFile(uri.path, flags, mode, device).thenFast(result => {
            const str = sprintf('IoFileMgrForUser.sceIoOpen("%s", %d(%s), 0%o)', filename, flags, setToString(FileOpenFlags, flags), mode);
            if (result == SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND) {
				log.error(str, result);
			} else {
				log.info(str, result);
			}
			return result;
		});
	}

	private openFile(filename: string, flags: FileOpenFlags, mode: FileMode, device: Device) {
		return PromiseFast.resolve().thenFast(() => this.context.fileManager.openAsync(filename, flags, mode, device))
			.thenFast(file => {
				return this.asyncIo.register(file);
			})
			.catch(e => {
				log.error('Not found', filename, e);
				return e instanceof VfsError ? e.code : SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
			})
		;
	}

	@nativeFunction(0x89AA9906, 150)
	@I32 sceIoOpenAsync(@STRING filename: string, @I32 flags: FileOpenFlags, @I32 mode: FileMode, @THREAD thread: Thread) {
        if (!filename) return SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
        const files = this.context.fileManager;
        const uri = files.resolveGuestPath(filename, thread.workingDirectory);
        let device;
        try {
            if (uri) device = files.getDevice(uri.device);
        } catch (error) {
            return this.pathError(error);
        }
        const file = new HleFile(new VfsEntry(), flags, device?.name);
        const id = this.asyncIo.register(file);
        const operation = uri ? IoFileMgrForUser.openAsyncOperation({module: this, path: uri.path, flags, mode, thread, file, id, device})
            : IoFileMgrForUser.missingCwd(undefined);
        const result = this.asyncIo.start(id, file, thread, 500, operation, false, id);
        if (result !== id) this.asyncIo.close(id, file, thread);
        return result;
	}

	@nativeFunction(0xFF5940B6, 150)
	@I32 sceIoCloseAsync(@I32 fileId: number, @THREAD thread: Thread) {
        const file = this.getFileById(fileId);
        if (!file) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        if (file.entry instanceof GuestIoFile) return SceKernelErrors.ERROR_KERNEL_UNSUPPORTED_OPERATION;
        return this.asyncIo.start(fileId, file, thread, 0, IoFileMgrForUser.closeAsyncOperation(undefined), true);
	}


    @nativeFunction(0xB2A628C1, 150)
    @I32 sceIoAssign(@STRING alias: string | null, @STRING physicalDevice: string | null, @STRING filesystem: string | null,
        @I32 mode: number, @U32 arg: number, @I32 argSize: number, @THREAD thread: Thread) {
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!alias || !physicalDevice || !filesystem || (mode !== 0 && mode !== 1)) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        try {
            this.context.fileManager.assignDevice(alias, filesystem, mode === 1);
            return 0;
        } catch (error) {
            return this.pathError(error);
        }
    }

    @nativeFunction(0x6D08A871, 150)
    @I32 sceIoUnassign(@STRING alias: string | null, @THREAD thread: Thread) {
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!alias) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        try {
            this.context.fileManager.unassignDevice(alias);
            return 0;
        } catch (error) {
            return this.pathError(error);
        }
    }

	@nativeFunction(0x810C4BC3, 150)
	@I32 sceIoClose(@I32 fileId: number, @THREAD thread: Thread) {
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        const file = this.getFileById(fileId);
        if (!file) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        if (file.entry instanceof GuestIoFile) {
            const {driver, argument} = file.entry;
            return this.callGuestFile(thread, file.entry, DriverFunction.Close, [], result => {
                if (result < 0) return result;
                this.fileUids.remove(fileId);
                const memory = this.context.memory;
                const count = driver.argument.low + 8;
                memory.writeInt32(count, memory.readUInt32(count) - 1);
                driver.users--;
                argument.deallocate();
                return result;
            });
        }
        const result = this.asyncIo.close(fileId, file, thread);
        if (result === 0 && file.onMemoryStick) return thread.runKernelWork(104, result, false);
        if (result === 0 && file.device === 'host0' && !this.waitError(thread)) {
            return thread.delay(100, AcceptCallbacks.NO);
        }
        return result;
	}

	@nativeFunction(0x42EC03AC, 150)
	@I32 sceIoWrite(@I32 fileId: number, @U32 address: number, @I32 length: number, @THREAD thread: Thread) {
        const standardOutput = fileId === IoFileMgrForUser.STDOUT_ID || fileId === IoFileMgrForUser.STDERR_ID;
        const file = this.fileUids.has(fileId) ? this.fileUids.get(fileId) : undefined;
        if (file && this.asyncIo.busy(file)) return SceKernelErrors.ERROR_KERNEL_ASYNC_BUSY;
        if (!standardOutput && !(file && (file.flags & FileOpenFlags.Write))) {
            return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        }
        if (!standardOutput) {
            const waitError = this.waitError(thread);
            if (waitError) return waitError;
        }
        const error = this.bufferError(address, length);
        if (error) return error;
        if (length === 0) return 0;
        if (standardOutput) {
            const pipe = this.stdioPipes?.get(fileId);
            if (pipe !== undefined) return this.context.threadManager.messagePipes.writeStream(thread, pipe, address, length);
            // Some games print from every vblank interrupt. Avoid decoding
            // stdout when neither a debugger nor a headless client needs it.
            const stderr = fileId === IoFileMgrForUser.STDERR_ID;
            if (!stderr && !log.isDebugEnabled && !this.context.onStdout.length) return 0;
            const str = this.context.memory.getPointerStream(address, length)!.readString(length);
            if (stderr) log.warn('STD[2]', str);
            else log.debug('STD[1]', str);
            this.context.onStdout.dispatch(str);
            return 0;
        }

        const input = this.context.memory.getPointerStream(address, length)!;
        if (!file) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        if (file.entry instanceof GuestIoFile) {
            return this.callGuestFile(thread, file.entry, DriverFunction.Write, [address, length]);
        }
        return this.write(file, input.toArrayBuffer());
	}

    @nativeFunction(0xAB96437F, 150)
    @I32 sceIoSync(@STRING deviceName: string | null, @I32 flag: number, @THREAD thread: Thread) {
        if (thread && deviceName) {
            const result = this.guestDeviceControl(thread, deviceName, deviceSyncCommand, [0, 0, 0, 0], flag);
            if (result !== undefined) return result;
        }
        const input = Stream.fromSize(4).writeInt32(flag).sliceFrom(0);
        return this.deviceControl(deviceName, deviceSyncCommand, input, null);
    }

    private write(file: HleFile, data: ArrayBuffer) {
        const length = data.byteLength;
        const offset = file.cursor;
        const append = !!(file.flags & FileOpenFlags.Append);
        const write = append ? file.entry.appendChunkAsync(data) :
            file.entry.writeChunkAsync(offset, data).thenFast(written => offset + written);
        return write.thenFast(position => {
            file.cursor = position;
            return append ? length : position - offset;
        }).catch(error => this.pathError(error));
    }

    private readByteLength(file: HleFile, count: number) {
        const requested = count * file.entry.blockSize;
        // Disc loaders can request the rest of a file with a count larger than RAM.
        // Bound the transfer before checking the destination, keeping negative counts invalid.
        return file.onUmd ? Math.min(requested, Math.max(0, file.entry.size - file.cursor)) : requested;
    }

	@nativeFunction(0x6A638D83, 150)
	@I32 sceIoRead(@I32 fileId: number, @U32 outputPointer: number, @I32 outputLength: number, @THREAD thread: Thread) {
        if (fileId === IoFileMgrForUser.STDIN_ID) return 0;
		if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        const file = this.getFileById(fileId);

        if (this.asyncIo.busy(file)) return SceKernelErrors.ERROR_KERNEL_ASYNC_BUSY;
        if (!(file.flags & FileOpenFlags.Read)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        const waitError = this.waitError(thread);
        if (waitError) return file.device === 'host0' && waitError === SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT ? -1 : waitError;
        const byteLength = this.readByteLength(file, outputLength);
        const error = this.bufferError(outputPointer, byteLength);
        // The driver rejects a null buffer after rescheduling the caller, even for an empty read.
        if (error === SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT) {
            return thread.delay(100, AcceptCallbacks.NO, error);
        }
        if (error) return error;
        if (byteLength === 0) return 0;
        if (file.entry instanceof GuestIoFile) {
            return this.callGuestFile(thread, file.entry, DriverFunction.Read, [outputPointer, outputLength]);
        }
        const offset = file.cursor;
        const data = file.onMemoryStick ? file.entry.readChunkImmediate(offset, byteLength) : undefined;
        if (data) {
            const transfer = 320 + data.byteLength / 15.5;
            const overhead = 720 + data.byteLength / 42;
            return thread.runDeviceWork('sceIoRead', overhead, transfer,
                IoFileMgrForUser.finishRead({module: this, file, pointer: outputPointer, offset, data}));
        }
        return this.read(file, outputPointer, byteLength);
	}

    private waitError(thread: Thread) {
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (!thread.state.IC || !thread.manager.dispatchEnabled) return SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT;
        return 0;
    }

    private bufferError(address: number, length: number) {
        if (length < 0 || (address & 0x80000000)) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        if (address === 0) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        const memory = this.context.memory;
        if (!memory.isValidAddress(address) || length > memory.availableAfterAddress(address)) {
            return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        }
        return 0;
    }

    private nextRawSector?: number;

    private umdReadTime(file: HleFile, length: number) {
        const transfer = length / UMD_BYTES_PER_US;
        if (file.entry.blockSize !== SECTOR_SIZE || !length) return transfer;
        // Model the drive head separately from the logical cursor. A cold read or
        // a long jump needs positioning time even when the host has the ISO cached.
        const sector = file.cursor / SECTOR_SIZE;
        const reposition = this.nextRawSector === undefined || Math.abs(sector - this.nextRawSector) > 100;
        this.nextRawSector = sector + length / SECTOR_SIZE;
        return reposition ? Math.max(100_000, transfer) : transfer;
    }

    private read(file: HleFile, address: number, length: number) {
        const offset = file.cursor;
        const manager = this.context.threadManager;
        const start = manager.clock.eventMicroseconds;
        const transfer = file.onUmd ? this.umdReadTime(file, length) : 0;
        return file.entry.readChunkAsync(offset, length).thenFast(data => {
            const result = this.finishRead(file, address, offset, data);
            // A cached level can otherwise finish loading before the previous scene fades out.
            // Charge only the outstanding transfer time and skip tiny header reads.
            if (!file.onUmd || data.byteLength <= 0x100 || !manager.running) return result;
            const remaining = start + transfer - manager.clock.eventMicroseconds;
            if (remaining <= 0) return result;
            return new PromiseFast<number>(resolve => {
                manager.clock.schedule(remaining, IoFileMgrForUser.publishRead({resolve, result}));
                manager.eventOcurred();
            });
        }, error => this.pathError(error));
    }

    private finishRead(file: HleFile, address: number, offset: number, data: ArrayBuffer) {
        this.context.memory.writeBytes(address, data);
        file.cursor = offset + data.byteLength;
        return data.byteLength / file.entry.blockSize;
    }

	@nativeFunction(0xA0B5A7C2, 150)
	@I32 sceIoReadAsync(@THREAD thread:Thread, @I32 fileId: number, @U32 outputPointer: number, @I32 outputLength: number) {
        const file = this.getFileById(fileId);
        if (!file) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        if (this.asyncIo.busy(file)) return SceKernelErrors.ERROR_KERNEL_ASYNC_BUSY;
        if (!(file.flags & FileOpenFlags.Read)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        const byteLength = this.readByteLength(file, outputLength);
        const error = this.bufferError(outputPointer, byteLength);
        if (error) return error;
        // A cached UMD read still occupies the drive. Publishing it immediately
        // can let a level load finish before its sound banks are ready.
        // AsyncIo counts host I/O against this deadline in guest microseconds.
        const transferUs = file.onUmd ? this.umdReadTime(file, byteLength) : byteLength / 100;
        return this.asyncIo.start(fileId, file, thread, Math.max(100, transferUs),
            IoFileMgrForUser.readAsyncOperation({module: this, file, thread, address: outputPointer, length: byteLength}));
	}

	@nativeFunction(0x0FACAB19, 150)
	@I32 sceIoWriteAsync(@I32 fileId: number, @U32 address: number, @I32 length: number, @THREAD thread: Thread) {
        const file = this.getFileById(fileId);
        if (!file) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        if (this.asyncIo.busy(file)) return SceKernelErrors.ERROR_KERNEL_ASYNC_BUSY;
        if (!(file.flags & FileOpenFlags.Write)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        const error = this.bufferError(address, length);
        if (error) return error;
        return this.asyncIo.start(fileId, file, thread, Math.max(100, length / 100),
            IoFileMgrForUser.writeAsyncOperation({module: this, file, address, length}));
	}

	@nativeFunction(0xE23EEC33, 150)
	@I32 sceIoWaitAsync(@THREAD thread: Thread, @I32 fileId: number, @PTR resultPointer: Stream | null) {
		return this.asyncIo.collect(fileId, resultPointer, thread, false, AcceptCallbacks.NO);
	}

	@nativeFunction(0x35DBD746, 150)
	@I32 sceIoWaitAsyncCB(@THREAD thread: Thread, @I32 fileId: number, @PTR resultPointer: Stream | null) {
		return this.asyncIo.collect(fileId, resultPointer, thread, false, AcceptCallbacks.YES);
	}

	@nativeFunction(0xA12A0514, 150)
	@I32 sceIoSetAsyncCallback(@I32 fileId: number, @I32 callbackId: number, @U32 argument: number) {
		if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
		const callbacks = this.context.callbackManager;
		const callback = callbacks.get(callbackId);
		if (!callback) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
		this.getFileById(fileId).onAsyncComplete = IoFileMgrForUser.notifyAsyncCompletion({callbacks, callback, id: callbackId, argument});
		return 0;
	}

	@nativeFunction(0x3251EA56, 150)
	@I32 sceIoPollAsync(@THREAD thread: Thread, @I32 fileId: number, @PTR resultPointer: Stream | null) {
		return this.asyncIo.collect(fileId, resultPointer, thread, true, AcceptCallbacks.NO);
	}

	@nativeFunction(0xCB05F8D6, 150)
	@I32 sceIoGetAsyncStat(@I32 fileId: number, @I32 poll: number, @PTR resultPointer: Stream | null, @THREAD thread: Thread) {
		return this.asyncIo.collect(fileId, resultPointer, thread, poll !== 0, AcceptCallbacks.NO);
	}

	@nativeFunction(0xB293727F, 150)
	@I32 sceIoChangeAsyncPriority(@I32 fileId: number, @I32 priority: number, @THREAD thread: Thread) {
		return this.asyncIo.changePriority(fileId, priority, thread);
	}

	_vfsStatToSceIoStat(stat: VfsStat) {
        const stat2 = new SceIoStat();
		stat2.size = stat.size;
		stat2.timeCreation = ScePspDateTime.fromDate(stat.timeCreation);
		stat2.timeLastAccess = ScePspDateTime.fromDate(stat.timeLastAccess);
		stat2.timeLastModification = ScePspDateTime.fromDate(stat.timeLastModification);
		stat2.deviceDependentData[0] = stat.dependentData0 || 0;
		stat2.deviceDependentData[1] = stat.dependentData1 || 0;

        stat2.mode = (stat.isDirectory ? 0x1000 : 0x2000) | (stat.readOnly ? 0o555 : 0o777);
        stat2.attributes = stat.isDirectory ? IOFileModes.Directory : IOFileModes.File;
        if (stat.readOnly) stat2.attributes |= 1;
		return stat2;
	}

    private writeStat(output: Stream, stat: VfsStat) {
        const data = Stream.fromSize(SceIoStat.struct.length);
        SceIoStat.struct.write(data, this._vfsStatToSceIoStat(stat));
        const size = SceIoStat.struct.offsetOfField('deviceDependentData');
        output.writeBytes(data.sliceWithLength(0, size).toUInt8Array());
        if (stat.dependentData0 !== undefined) output.writeInt32(stat.dependentData0);
        if (stat.dependentData1 !== undefined) {
            output.sliceFrom(size + 4).writeInt32(stat.dependentData1);
        }
    }

    private guestPath(path: string) {
        return this.context.fileManager.resolveGuestPath(path, this.context.threadManager?.current?.workingDirectory)?.path;
    }

	@nativeFunction(0xACE946E8, 150)
	@I32 sceIoGetstat(@STRING fileName: string, @PTR sceIoStatPointer: Stream): any {
        if (/^[^:]+:\/*$/.test(fileName)) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        const path = this.guestPath(fileName);
        if (!path) return SceKernelErrors.ERROR_KERNEL_NOCWD;
        return PromiseFast.resolve().thenFast(() => this.context.fileManager.getStatAsync(path))
            .thenFast(stat => {
                if (!sceIoStatPointer || sceIoStatPointer === Stream.INVALID) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
                this.writeStat(sceIoStatPointer, stat);
                return 0;
            }).catch(error => error instanceof VfsError ? error.code : SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND);
	}

	@nativeFunction(0x55F4717D, 150)
	@I32 sceIoChdir(@STRING path: string, @THREAD thread: Thread) {
		log.info(sprintf('IoFileMgrForUser.sceIoChdir("%s")', path));
        const files = this.context.fileManager;
        const directory = files.resolveGuestPath(path, thread.workingDirectory);
        if (!directory) return SceKernelErrors.ERROR_KERNEL_NOCWD;
        try {
            files.getDevice(directory.device);
            thread.workingDirectory = directory;
            return 0;
        } catch (error) {
            return this.pathError(error);
        }
	}

    @nativeFunction(0xB8A740F4, 150)
    @I32 sceIoChstat(@STRING path: string, @PTR input: Stream, @U32 change: number) {
        if (!input || input === Stream.INVALID || input.length < SceIoStat.struct.length) {
            return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        }
        if (!(change & 3)) return 0;
        const stat = SceIoStat.struct.read(input);
        const readOnly = change & 2 ? !!(stat.attributes & 1) : !(stat.mode & 0o222);
        const name = this.guestPath(path);
        return name ? this.pathOperation(this.context.fileManager.setReadOnlyAsync(name, readOnly)) : SceKernelErrors.ERROR_KERNEL_NOCWD;
    }

	/*
	[HlePspFunction(NID = 0x71B19E77, FirmwareVersion = 150)]
	public int sceIoLseekAsync(SceUID FileId, long Offset, SeekAnchor Whence)
	{
		const File = HleIoManager.HleIoDrvFileArgPool.Get(FileId);
		File.AsyncLastResult = sceIoLseek(FileId, Offset, Whence);
		_DelayIo(IoDelayType.Seek);
		return 0;
	}
	*/

	@nativeFunction(0x71B19E77, 150)
	@I32 sceIoLseekAsync(@I32 fileId: number, @I64 offset: Integer64, @I32 whence: number, @THREAD thread: Thread) {
		return this.seekAsync(fileId, offset.getNumber(), whence, thread);
	}

	@nativeFunction(0x1B385D8F, 150)
	@I32 sceIoLseek32Async(@I32 fileId: number, @I32 offset: number, @I32 whence: number, @THREAD thread: Thread) {
		return this.seekAsync(fileId, offset, whence, thread);
	}

	private seekAsync(id: number, offset: number, whence: number, thread: Thread) {
		const file = this.getFileById(id);
		if (!file) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
		if (whence < SeekAnchor.Set || whence > SeekAnchor.End) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
		return this.asyncIo.start(id, file, thread, 100, IoFileMgrForUser.seekAsyncOperation({module: this, file, offset, whence}));
	}

	@nativeFunction(0x27EB27B8, 150)
	@I64 sceIoLseek(@I32 fileId: number, @I64 offset: Integer64, @I32 whence: number, @THREAD thread: Thread) {
		const position = this._seek(fileId, offset.getNumber(), whence);
		const result = Integer64.fromNumber(position);
		if (position < 0 || thread.state.insideInterrupt || !thread.state.IC || !thread.manager.dispatchEnabled) return result;
		return thread.delay(100, AcceptCallbacks.NO, result);
	}

	@nativeFunction(0x68963324, 150)
	@I32 sceIoLseek32(@I32 fileId: number, @I32 offset: number, @I32 whence: number) {
        const result = this._seek(fileId, offset, whence);
        //log.info(sprintf('IoFileMgrForUser.sceIoLseek32(%d, %d, %d) : %d', fileId, offset, whence, result));
		return result;
	}

	@nativeFunction(0x06A70004, 150)
	@I32 sceIoMkdir(@STRING path: string, @I32 accessMode: number) {
        const name = this.guestPath(path);
        return name ? this.pathOperation(this.context.fileManager.mkdirAsync(name)) : SceKernelErrors.ERROR_KERNEL_NOCWD;
	}

    @nativeFunction(0x1117C65F, 150)
    @I32 sceIoRmdir(@STRING path: string) {
        const name = this.guestPath(path);
        return name ? this.pathOperation(this.context.fileManager.rmdirAsync(name)) : SceKernelErrors.ERROR_KERNEL_NOCWD;
    }

    @nativeFunction(0xF27A9C51, 150)
    @I32 sceIoRemove(@STRING path: string) {
        const name = this.guestPath(path);
        return name ? this.pathOperation(this.context.fileManager.removeAsync(name)) : SceKernelErrors.ERROR_KERNEL_NOCWD;
    }

    @nativeFunction(0x779103A0, 150)
    @I32 sceIoRename(@STRING from: string, @STRING to: string) {
        try {
            if (!from || !to) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
            const source = this.guestPath(from), target = this.guestPath(to);
            if (!source || !target) return SceKernelErrors.ERROR_KERNEL_NOCWD;
            return this.pathOperation(this.context.fileManager.renameAsync(source, target));
        } catch (error) {
            return this.pathError(error);
        }
    }

    private pathOperation(operation: Promise<void> | PromiseFast<void>) {
        return PromiseFast.resolve(operation).thenFast(() => 0, error => this.pathError(error));
    }

    private pathError(error: unknown) {
        return error instanceof VfsError ? error.code : SceKernelErrors.ERROR_ERRNO_IO_ERROR;
    }

	@nativeFunction(0xB29DDF9C, 150)
	@U32 sceIoDopen(@STRING path: string) {
		if (!path) return SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
        const name = this.guestPath(path);
        if (!name) return SceKernelErrors.ERROR_KERNEL_NOCWD;
		log.log(`sceIoDopen("${path}")`);
		return PromiseFast.fromPromise(this.context.fileManager.openDirectoryAsync(name)).thenFast((directory) => {
			log.log(`opened directory "${path}"`);
			return this.directoryUids.allocate(directory);
		}).catch((error) => {
			// Games probe optional install and save directories on an empty stick.
			if (error instanceof VfsError && error.code === SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND) {
				log.debug(`sceIoDopen("${path}"): directory not found`);
			} else {
				log.error(error);
			}
			return error instanceof VfsError ? error.code : SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
		});
	}

	@nativeFunction(0xEB092469, 150)
	@U32 sceIoDclose(@I32 fileId: number) {
		if (!this.directoryUids.has(fileId)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
		this.directoryUids.get(fileId).close();
		this.directoryUids.remove(fileId);
		return 0;
	}

	@nativeFunction(0xE3EB004C, 150)
	@I32 sceIoDread(@I32 fileId: number, @PTR hleIoDirentPtr: Stream) {
		if (!this.directoryUids.has(fileId)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        if (!hleIoDirentPtr || hleIoDirentPtr === Stream.INVALID) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
        const directory = this.directoryUids.get(fileId);
        const remaining = directory.left;
        const name = HleIoDirent.struct.offsetOfField('name');
        if (remaining === 0) {
            hleIoDirentPtr.sliceFrom(name).writeInt8(0);
            return 0;
        }
        const stat = directory.read();
        const longName = (stat.name ?? '').slice(0, 255);
        this.writeStat(hleIoDirentPtr, stat);
        hleIoDirentPtr.sliceFrom(name).writeStringz(longName);
        if (stat.shortName !== undefined) {
            const privateData = HleIoDirent.struct.offsetOfField('privateData');
            if (hleIoDirentPtr.length >= privateData + 4) {
                this.writeFatDirentNames(hleIoDirentPtr.sliceFrom(privateData).readUInt32(), stat.shortName, longName);
            }
        }
        return directory.isUmd ? 1 : remaining;
	}

    private writeFatDirentNames(pointer: number, shortName: string, longName: string) {
        const output = this.context.memory.getPointerStream(pointer);
        if (!output) return;
        if (this.context.compiledSdkVersion < 0x03080000) {
            if (output.available < 13 + 256) return;
            output.writeStringz(shortName);
            output.sliceFrom(13).writeStringz(longName);
        } else {
            const bufferSize = 1044;
            if (output.available < bufferSize || output.readUInt32() < bufferSize) return;
            output.writeStringz(shortName);
            output.sliceFrom(20).writeStringz(longName);
        }
    }

	_seek(fileId: number, offset: number, whence: number) {
		if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR | 0;
        const file = this.getFileById(fileId);
        if (this.asyncIo.busy(file)) return SceKernelErrors.ERROR_KERNEL_ASYNC_BUSY | 0;
        return this.seekFile(file, offset, whence);
    }

    private seekFile(file: HleFile, offset: number, whence: number, sectorIoctl = false) {
        const blockSize = file.entry.blockSize;
        offset *= blockSize;
        let position: number;
        switch (whence) {
			case SeekAnchor.Set:
				position = offset;
				break;
			case SeekAnchor.Cursor:
				position = file.cursor + offset;
				break;
			case SeekAnchor.End:
				position = file.entry.size + offset;
				break;
            default:
                return SceKernelErrors.ERROR_KERNEL_INVALID_SEEK_ANCHOR | 0;
		}
        if (sectorIoctl && (position < 0 || position > file.entry.size)) return SceKernelErrors.ERROR_ERRNO_INVALID_FILE_SIZE | 0;
        if (position < 0 || position > 0xffffffff * blockSize) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT | 0;
        file.cursor = position;
        return sectorIoctl ? 0 : position / blockSize;
	}
}

registerStateTypes('hle.io', {GuestIoFile});
