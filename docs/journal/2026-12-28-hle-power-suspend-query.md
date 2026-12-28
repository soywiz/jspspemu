# Honor kernel system-event suspend vetoes

## Change

After power locks are released, the power worker sends suspend query `0x100` through the registered system-event chain with interrupts masked. A negative result ends the chain, sends cancellation `0x101`, and releases software request waiters without publishing the suspending flag or freezing the guest. An approved query sends `0x102` and continues to the existing suspend path. Both request paths share the same query. [uOFW power worker](https://github.com/uofw/uofw/blob/master/src/kd/power/powerSwitch.c)

The callback receives the 64-byte suspend payload, its 128-byte nested record with the emulated SDK version and game information pointer, and the default wake condition. The query also receives a result pointer. The init PARAM.SFO pointer and size are zero because the emulator currently keeps parsed game metadata. Later suspend and resume phases remain pending. [uOFW system-event ABI](https://github.com/uofw/uofw/blob/master/include/sysmem_sysevent.h)

## Verification

- Both guest regression cases failed at the missing query event with the previous `scePower` module. On the JIT and interpreter, the registered MIPS handler validates the event IDs and payload, vetoes the software request and virtual switch, then allows a new request to suspend and resume. The fixture verifies that the canceled request releases its waiter and leaves the resume count unchanged.
- Build, 1077 unit tests, and 12 server tests passed. The Deno bundle first failed to resolve `ws` from an external temporary directory. Running the same bundle from the project cache resolved the dependency.
- `power/power`, `power/volatile/lock`, `power/volatile/trylock`, `rtc/rtc`, `display/vblankphase`, and `threads/callbacks/callbacks` passed on the JIT, interpreter, and Wasm.
- The pinned audit keeps `scePowerRequestSuspend` partial, with 424 reviewed pairs still pending. A physical PSP capture of a system-event veto remains pending.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
