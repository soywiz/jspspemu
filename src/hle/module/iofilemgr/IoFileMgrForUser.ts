import {AcceptCallbacks, DebugOnce, delay, logger, PromiseFast, setToString, sprintf, UidCollection, WaitingThreadInfo} from "../../../global/utils";
import {Stream} from "../../../global/stream";
import {Integer64} from "../../../global/int64";
import {SceKernelErrors} from "../../SceKernelErrors";
import {EmulatorContext} from "../../../emu/context";
import {I32, I64, nativeFunction, PTR, STRING, THREAD, U32} from "../../utils";
import {HleDirectory, HleFile, Uri} from "../../manager/file";
import {FileMode, FileOpenFlags, VfsStat} from "../../vfs/vfs";
import {VfsError} from "../../vfs/errors";
import {Thread} from "../../manager/thread";
import {HleIoDirent, IOFileModes, SceIoStat, ScePspDateTime, SeekAnchor} from "../../structs";

//const console = logger.named('module.IoFileMgrForUser');
const log = logger.named('module.IoFileMgrForUser');

export class IoFileMgrForUser {
	constructor(private context: EmulatorContext) { }

	@nativeFunction(0x54F5FB11, 150)
	@U32 sceIoDevctl(@STRING deviceName: string, @U32 command: number, @U32 inputPointer: number, @I32 inputLength: number, @U32 outputPointer: number, @I32 outputLength: number) {
        const input = this.deviceBuffer(inputPointer, inputLength);
		const output = this.deviceBuffer(outputPointer, outputLength);

        if (!deviceName) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        try {
            return this.context.fileManager.devctlAsync(deviceName, command, input, output);
        } catch (error) {
            return this.pathError(error);
        }
	}

    @nativeFunction(0x63632449, 150)
    @I32 sceIoIoctl(@I32 fd: number, @U32 command: number, @U32 inputPointer: number, @I32 inputLength: number,
        @U32 outputPointer: number, @I32 outputLength: number) {
        if (!this.hasFileById(fd)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        const input = this.deviceBuffer(inputPointer, inputLength);
        const output = this.deviceBuffer(outputPointer, outputLength);
        return this.getFileById(fd).entry.ioctl(command, input, output);
    }

    private deviceBuffer(pointer: number, length: number) {
        return this.bufferError(pointer, length) ? null : this.context.memory.getPointerStream(pointer, length);
    }

    static STDIN_ID = 0
    static STDOUT_ID = 1
    static STDERR_ID = 2
	fileUids = new UidCollection<HleFile>(3);

	directoryUids = new UidCollection<HleDirectory>(1);

	hasFileById(id:number):boolean { return this.fileUids.has(id); }
	getFileById(id:number):HleFile { return this.fileUids.get(id); }

	@nativeFunction(0x109F50BC, 150)
	@I32 sceIoOpen(@STRING filename: string, @I32 flags: FileOpenFlags, @I32 mode: FileMode, @THREAD thread: Thread) {
        if (!filename) return SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
        const waitError = this.waitError(thread);
        if (waitError) {
            const device = this.context.fileManager.cwd.append(new Uri(filename)).device.toLowerCase();
            return device === 'host0' && waitError === SceKernelErrors.ERROR_KERNEL_WAIT_CAN_NOT_WAIT ? -1 : waitError;
        }
        try {
            const file = this.context.fileManager.openImmediate(filename, flags, mode);
            if (file) return this.fileUids.allocate(file);
        } catch (error) {
            return this.pathError(error);
        }
		return this._sceIoOpenAsync(filename, flags, mode).thenFast(result => {
            const str = sprintf('IoFileMgrForUser.sceIoOpen("%s", %d(%s), 0%o)', filename, flags, setToString(FileOpenFlags, flags), mode);
            if (result == SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND) {
				log.error(str, result);
			} else {
				log.info(str, result);
			}
			return result;
		});
	}

	private _sceIoOpenAsync(filename: string, flags: FileOpenFlags, mode: FileMode) {
		return PromiseFast.resolve().thenFast(() => this.context.fileManager.openAsync(filename, flags, mode))
			.thenFast(file => {
				return this.fileUids.allocate(file);
			})
			.catch(e => {
				log.error('Not found', filename, e);
				return e instanceof VfsError ? e.code : SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
			})
		;
	}

	@nativeFunction(0x89AA9906, 150)
	@I32 sceIoOpenAsync(@STRING filename: string, @I32 flags: FileOpenFlags, @I32 mode: FileMode) {
		log.info(sprintf('IoFileMgrForUser.sceIoOpenAsync("%s", %d(%s), 0%o)', filename, flags, setToString(FileOpenFlags, flags), mode));
		//if (filename == '') return PromiseFast.resolve(0);

		return this._sceIoOpenAsync(filename, flags, mode).thenFast(fileId => {
			if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
            const file = this.getFileById(fileId);
            file.setAsyncOperation(PromiseFast.resolve(Integer64.fromNumber(fileId)));
			log.info('-->', fileId);
			return fileId;
		})
	}

	@nativeFunction(0xFF5940B6, 150)
	@I32 sceIoCloseAsync(@I32 fileId: number) {
        log.info(sprintf('IoFileMgrForUser.closeAsync(%d)', fileId));
		//if (filename == '') return PromiseFast.resolve(0);

		if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
        const file = this.getFileById(fileId);
        if (file) file.close();

		//file.setAsyncOperation(PromiseFast.resolve(Integer64.fromInt(fileId)));
		//file.setAsyncOperation(PromiseFast.resolve(Integer64.fromInt(0)));

        (async () => {
            await delay(100)
            this.fileUids.remove(fileId);
        })()

        file.setAsyncOperation(Integer64.ZERO);

		return 0;
	}


	@nativeFunction(0xB2A628C1, 150)
	@I32 sceIoAssign(@STRING device1: string, @STRING device2: string, @STRING device3: string, @I32 mode: number, @PTR unk1Ptr: Stream, @I64 unk2: Integer64) {
		// IoFileMgrForUser.sceIoAssign(Device1:'disc0:', Device2:'umd0:', Device3:'isofs0:', mode:1, unk1:0x00000000, unk2:0x0880001E)
		log.warn(sprintf("sceIoAssign not implemented! %s -> %s -> %s", device1, device2, device3));
		return 0;
	}

	@nativeFunction(0x810C4BC3, 150)
	@I32 sceIoClose(@I32 fileId: number) {
		if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        const file = this.getFileById(fileId);
        if (file) file.close();
		this.fileUids.remove(fileId);
		return 0;
	}

	@nativeFunction(0x42EC03AC, 150)
	@I32 sceIoWrite(@I32 fileId: number, @U32 address: number, @I32 length: number, @THREAD thread: Thread) {
        const standardOutput = fileId === IoFileMgrForUser.STDOUT_ID || fileId === IoFileMgrForUser.STDERR_ID;
        const file = this.fileUids.has(fileId) ? this.fileUids.get(fileId) : undefined;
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
        const input = this.context.memory.getPointerStream(address, length)!;
        if (standardOutput) {
            const str = input.readString(length);
            log.warn(`STD[${fileId}]`, str);
            this.context.onStdout.dispatch(str);
            return 0;
        }

        if (!file) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        const data = input.toArrayBuffer();
        const offset = file.cursor;
        const append = !!(file.flags & FileOpenFlags.Append);
        const write = append ? file.entry.appendChunkAsync(data) :
            file.entry.writeChunkAsync(offset, data).thenFast(written => offset + written);
        return write.thenFast(position => {
            file.cursor = position;
            return append ? length : position - offset;
        }).catch(error => this.pathError(error));
	}

	@nativeFunction(0x6A638D83, 150)
	@I32 sceIoRead(@I32 fileId: number, @U32 outputPointer: number, @I32 outputLength: number, @THREAD thread: Thread) {
        if (fileId === IoFileMgrForUser.STDIN_ID) return 0;
		if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        const file = this.getFileById(fileId);

        if (!(file.flags & FileOpenFlags.Read)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
        const waitError = this.waitError(thread);
        if (waitError) return waitError;
        const error = this.bufferError(outputPointer, outputLength);
        // The driver rejects a null buffer after rescheduling the caller, even for an empty read.
        if (error === SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT) {
            return thread.delay(100, AcceptCallbacks.NO, error);
        }
        if (error) return error;
        if (outputLength === 0) return 0;
        return this.read(file, outputPointer, outputLength);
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

    private read(file: HleFile, address: number, length: number) {
        const offset = file.cursor;
        return file.entry.readChunkAsync(offset, length).thenFast(data => {
            this.context.memory.writeBytes(address, data);
            file.cursor = offset + data.byteLength;
            return data.byteLength;
        });
    }

	@nativeFunction(0xA0B5A7C2, 150)
	@I32 sceIoReadAsync(@THREAD thread:Thread, @I32 fileId: number, @U32 outputPointer: number, @I32 outputLength: number) {
		if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
        const file = this.getFileById(fileId);

        // SCE_KERNEL_ERROR_ASYNC_BUSY

		file.setAsyncOperation(file.entry.readChunkAsync(file.cursor, outputLength).thenFast(readedData => {
			//log.log('sceIoReadAsync', file, fileId, outputLength, readedData.byteLength, new Uint8Array(readedData));
			file.cursor += readedData.byteLength;
			//log.info(thread, 'readed', new Uint8Array(readedData));
			this.context.memory.writeBytes(outputPointer, readedData);
			return Integer64.fromNumber(readedData.byteLength);
		}));

		return 0;
	}

	_sceIoWaitAsyncCB(thread: Thread, fileId: number, resultPointer: Stream): number | PromiseFast<number> {
		thread.state.LO = fileId;

		if (!this.fileUids.has(fileId)) {
			if (DebugOnce('_sceIoWaitAsyncCB', 100)) log.info('_sceIoWaitAsyncCB', fileId, 'file not found');
			return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
		}

        const file = this.getFileById(fileId);
        if (thread.state.insideInterrupt) return SceKernelErrors.ERROR_KERNEL_CANNOT_BE_CALLED_FROM_INTERRUPT;
        if (file.asyncOperation && !file.asyncResult) {
            const waitError = this.waitError(thread);
            if (waitError) return waitError;
        }
        if (file.asyncResult && this.waitError(thread)) {
            if (resultPointer && resultPointer.available >= 8) resultPointer.writeInt64(file.asyncResult);
            return 0;
        }

        if (file.asyncOperation) {
			if (DebugOnce('_sceIoWaitAsyncCB', 100)) log.info(thread.name, ':_sceIoWaitAsyncCB', fileId, 'completed');
			return file.asyncOperation.thenFast(result => {
				//debugger;
				if (DebugOnce('_sceIoWaitAsyncCB', 100)) log.info(thread.name, ':_sceIoWaitAsyncCB', fileId, 'result: ', result.getNumber());
				resultPointer.writeInt64(result);
				return 0;
			});
		} else {
			if (DebugOnce('_sceIoWaitAsyncCB', 100)) log.info(thread.name, ':_sceIoWaitAsyncCB', fileId, 'incompleted');
			resultPointer.writeInt64(Integer64.fromNumber(0));
			return 1;
		}
	}


	@nativeFunction(0xE23EEC33, 150)
	@I32 sceIoWaitAsync(@THREAD thread: Thread, @I32 fileId: number, @PTR resultPointer: Stream) {
		return this._sceIoWaitAsyncCB(thread, fileId, resultPointer);
	}

	@nativeFunction(0x35DBD746, 150)
	@I32 sceIoWaitAsyncCB(@THREAD thread: Thread, @I32 fileId: number, @PTR resultPointer: Stream) {
		const result = this._sceIoWaitAsyncCB(thread, fileId, resultPointer);
		if (typeof result === 'number') return result;
		return new WaitingThreadInfo('sceIoWaitAsyncCB', this.context.fileManager, result, AcceptCallbacks.YES);
	}

	@nativeFunction(0xA12A0514, 150)
	@I32 sceIoSetAsyncCallback(@I32 fileId: number, @I32 callbackId: number, @U32 argument: number) {
		if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR;
		const callbacks = this.context.callbackManager;
		const callback = callbacks.get(callbackId);
		if (!callback) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ARGUMENT;
		this.getFileById(fileId).onAsyncComplete = () => {
			if (callbacks.get(callbackId) === callback) callbacks.notify(callbackId, argument);
		};
		return 0;
	}

	@nativeFunction(0x3251EA56, 150)
	@U32 sceIoPollAsync(@THREAD thread: Thread, @I32 fileId: number, @PTR resultPointer: Stream) {
		//log.info('sceIoPollAsync', fileId);
		if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
        const file = this.getFileById(fileId);

        if (file.asyncResult) {
			//return this._sceIoWaitAsyncCB(thread, fileId, resultPointer);
			//if (DebugOnce('sceIoPollAsync', 100)) log.log(thread.name, ':sceIoPollAsync', fileId, 'resolved -> ', file.asyncResult.number);
			resultPointer.writeInt64(file.asyncResult);
			return 0;
		} else {
			//if (DebugOnce('sceIoPollAsync', 100)) log.log(thread.name, ':sceIoPollAsync', fileId, 'not resolved');

			//log.log('not resolved');
			resultPointer.writeInt64(Integer64.fromInt(0));
			return 1;
		}
	}

	/*
	[HlePspFunction(NID = 0xA0B5A7C2, FirmwareVersion = 150)]
	public int sceIoReadAsync(SceUID FileId, byte * OutputPointer, int OutputSize)
	{
		const File = HleIoManager.HleIoDrvFileArgPool.Get(FileId);
		File.AsyncLastResult = sceIoRead(FileId, OutputPointer, OutputSize);

		_DelayIo(IoDelayType.Read, OutputSize);

		return 0;
	}
	*/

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

	@nativeFunction(0xACE946E8, 150)
	@I32 sceIoGetstat(@STRING fileName: string, @PTR sceIoStatPointer: Stream): any {
        if (/^[^:]+:\/*$/.test(fileName)) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT;
        return PromiseFast.resolve().thenFast(() => this.context.fileManager.getStatAsync(fileName))
            .thenFast(stat => {
                if (!sceIoStatPointer || sceIoStatPointer === Stream.INVALID) return SceKernelErrors.ERROR_KERNEL_ILLEGAL_ADDR;
                this.writeStat(sceIoStatPointer, stat);
                return 0;
            }).catch(error => error instanceof VfsError ? error.code : SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND);
	}

	@nativeFunction(0x55F4717D, 150)
	@I32 sceIoChdir(@STRING path: string) {
		log.info(sprintf('IoFileMgrForUser.sceIoChdir("%s")', path));
		try {
			this.context.fileManager.chdir(path);
			return 0;
		} catch (e) {
			log.error(e);
			return SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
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
        return this.pathOperation(this.context.fileManager.setReadOnlyAsync(path, readOnly));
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
	@I32 sceIoLseekAsync(@I32 fileId: number, @I64 offset: Integer64, @I32 whence: number) {
		//const file = this.getFileById(fileId);
		if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
        const file = this.getFileById(fileId);
        const result = this._seek(fileId, offset.getNumber(), whence);
        file.setAsyncOperationNow(Integer64.fromNumber(result));
		return 0;
	}

	@nativeFunction(0x27EB27B8, 150)
	@I64 sceIoLseek(@I32 fileId: number, @I64 offset: Integer64, @I32 whence: number) {
        const result = this._seek(fileId, offset.getNumber(), whence);
        //log.info(sprintf('IoFileMgrForUser.sceIoLseek(%d, %d, %d): %d', fileId, offset, whence, result));
		return Integer64.fromNumber(result);
	}

	@nativeFunction(0x68963324, 150)
	@I32 sceIoLseek32(@I32 fileId: number, @I32 offset: number, @I32 whence: number) {
        const result = this._seek(fileId, offset, whence);
        //log.info(sprintf('IoFileMgrForUser.sceIoLseek32(%d, %d, %d) : %d', fileId, offset, whence, result));
		return result;
	}

	@nativeFunction(0x06A70004, 150)
	@I32 sceIoMkdir(@STRING path: string, @I32 accessMode: number) {
		return this.pathOperation(this.context.fileManager.mkdirAsync(path));
	}

    @nativeFunction(0x1117C65F, 150)
    @I32 sceIoRmdir(@STRING path: string) {
        return this.pathOperation(this.context.fileManager.rmdirAsync(path));
    }

    @nativeFunction(0xF27A9C51, 150)
    @I32 sceIoRemove(@STRING path: string) {
        return this.pathOperation(this.context.fileManager.removeAsync(path));
    }

    @nativeFunction(0x779103A0, 150)
    @I32 sceIoRename(@STRING from: string, @STRING to: string) {
        try {
            return this.pathOperation(this.context.fileManager.renameAsync(from, to));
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
		log.log(`sceIoDopen("${path}")`);
		return PromiseFast.fromPromise(this.context.fileManager.openDirectoryAsync(path)).thenFast((directory) => {
			log.log(`opened directory "${path}"`);
			return this.directoryUids.allocate(directory);
		}).catch((error) => {
			log.error(error);
			return SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND;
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
        return remaining;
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

	@nativeFunction(0xB293727F, 150)
	@I32 sceIoChangeAsyncPriority(@I32 fileId: number, @I32 priority: number) {
		return 0;
	}

	_seek(fileId: number, offset: number, whence: number) {
		if (!this.hasFileById(fileId)) return SceKernelErrors.ERROR_KERNEL_BAD_FILE_DESCRIPTOR | 0;
        const file = this.getFileById(fileId);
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
        if (position < 0 || position > 0xffffffff) return SceKernelErrors.ERROR_ERRNO_INVALID_ARGUMENT | 0;
        file.cursor = position;
		return file.cursor;
	}
}

