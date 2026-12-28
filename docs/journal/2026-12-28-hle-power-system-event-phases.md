# Dispatch kernel suspend and resume phases

## Change

The power worker keeps its guest event payload in kernel RAM from the initial query through resume completion. It dispatches phase 2 in descending order around the suspending notification, polls phase 1 every 10 ms until the handlers and power locks permit suspension, and publishes freeze and descending phase 0. Wake restores EDRAM before ascending phase 0 and releases volatile memory afterward. After the next VBlank ends, the worker sends melt, polls busy resume handlers every 5 ms, and publishes completion before releasing request waiters. The firmware operations that dispatch events with interrupts masked use the same boundary. [uOFW power worker](https://github.com/uofw/uofw/blob/master/src/kd/power/powerSwitch.c)

Both payloads expose the pre-freeze system timestamp. The resume interval follows the half-second counter calculation using the emulated RTC. The init PARAM.SFO fields and additional firmware resume record still need support. The pinned references leave the suspend request as a placeholder. [uOFW event ABI](https://github.com/uofw/uofw/blob/master/include/sysmem_sysevent.h) · [PPSSPP power implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/scePower.cpp)

## Verification

- The new MIPS guest fixture failed on both engines at the first event following the approved query. It now verifies every event ID, the stable payload addresses, result pointers, the pre-freeze clock on both payloads, and the request waiter across busy suspend and resume retries with the PSP data cache enabled.
- The fixture saves mid-suspend and replays the pending retry using both the in-memory save and the encoded save format. The first save attempt needed the symbol lookup that an ordinary title supplies. With the lookup installed, both formats restored the guest event log and scheduled retry on the JIT and interpreter.
- Build, 1079 unit tests, and 12 server tests passed. `power/power`, `power/volatile/lock`, `power/volatile/trylock`, `rtc/rtc`, `display/vblankphase`, and `threads/callbacks/callbacks` passed on the interpreter and Wasm.
- All six full JIT integration shards passed, totaling 808 tests, including the paired networking and thread suspension captures.
- The reviewed inventory still contains 424 pending pairs. Hardware captures for the busy system-event retries remain pending.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
