# PSP I/O descriptor queries and driver cancellation

## Change

- `sceIoGetDevType` identifies open filesystem and raw block handles, and reports a registered guest driver's device type. `sceIoGetFdList` writes as many descriptor IDs as its entry capacity permits and reports the total separately.
- Enumeration preserves the existing emulator descriptor numbers, including standard streams and any file or directory handles that share numerical IDs. Each numeric descriptor appears once in the list.
- `sceIoCancel` calls an installed PSP driver's cancellation callback with its open-file argument. A successful driver response becomes zero and the descriptor stays open. Built-in storage devices and standard streams report the [firmware's unsupported-operation result](https://github.com/uofw/uofw/blob/master/src/kd/iofilemgr/iofilemgr.c) for drivers without cancellation.

## Verification

- Four guest syscall regressions failed on missing imports and pass on both CPU backends. They open a file and raw UMD, check list capacity and errors, and register a PSP driver whose cancellation handler records the guest file argument. The JIT test needed the ordinary callback dispatcher to finish the driver call before checking the descriptor.
- Build, 817 Node tests and 12 server tests passed. Four checked-in PSP fixtures passed on the JIT and two passed on the interpreter. The initial focused integration run used absent fixture paths. The verified run selected the existing `io/iodrv/iodrv`, `io/io/io`, `io/async/async` and `io/open/tty0` programs.
- The pinned audit reports 698 unresolved candidates. The three I/O imports now resolve and the upstream emulator's private async completion hook remains outside the firmware API.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
