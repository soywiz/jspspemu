import {SceKernelErrors} from "../SceKernelErrors";

export class VfsError extends Error {
    constructor(readonly code: number, message: string) { super(message); }
}

export class FileNotFoundError extends VfsError {
    constructor(message: string) { super(SceKernelErrors.ERROR_ERRNO_FILE_NOT_FOUND, message); }
}
