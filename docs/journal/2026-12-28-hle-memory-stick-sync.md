# Wait for queued Memory Stick storage operations in sceIoSync

## Change

The firmware reduces `sceIoSync` to device control `0x100` with a four-byte flag. The user and kernel imports now pass that request through the device manager. An available virtual Memory Stick waits for operations already queued by the backing store. Writes that have staged an upload remain subject to the existing uploader lifecycle. Missing devices return the device error. The pending ledger retains the registered guest driver path, which requires its device-control callback. [uOFW I/O manager](https://github.com/uofw/uofw/blob/master/src/kd/iofilemgr/iofilemgr.c)

## Verification

- The guest fixture pauses an actual storage commit while it calls the user import. Before the change the guest returned success immediately on both engines. After the change it waits, resumes once the commit finishes, and confirms the kernel alias and absent device errors. It replaces the former test that only asserted an unconditional zero.
- The build passed. Unit and server results were 1035/1035 and 12/12. The PSP captures `io/async/async`, `io/fatmsdevctl/fatmsdevctl`, `io/iodrv/iodrv`, and `io/io/io` passed in the JavaScript JIT and interpreter. Those captures exercise neighboring I/O paths. The controlled commit fixture verifies the synchronization itself.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
