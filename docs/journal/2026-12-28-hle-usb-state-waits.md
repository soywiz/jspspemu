# USB state waits and connection events

## Change

- `sceUsbWaitState` and `sceUsbWaitStateCB` now wait for the requested combination of PSP USB state bits. State changes wake matching guest threads through the existing kernel wait queue, and timeouts report the USB error code and update the guest timeout pointer.
- Starting, stopping, activating and deactivating a driver notify the queue. The live camera and microphone ports also notify it when their connection changes. Callback-enabled waits use the scheduler's normal callback and resume path.

## Verification

- Two guest syscall regressions failed on missing imports and pass on both CPU backends. They verify argument errors, AND and OR modes, the live camera connection path using a test input, deactivation, remaining time and USB timeout.
- Build, 825 Node tests and 12 server tests passed. Four PSP wait and callback fixtures passed on the JIT and two passed on the interpreter. The catalog has no direct USB wait fixture, so the new exports were exercised by MIPS guest stubs and simulated host attachment.
- The pinned audit reports 688 unresolved candidates, down two from the DMA checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
