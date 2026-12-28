# Power off a PSP title through the standby request

## Problem

The software standby import was absent. The pinned emulators leave standby unimplemented. uOFW shows the user and driver entry points queuing a standby request. It follows the suspend preparation sequence with the standby flag set, sends the standby callback, and powers off instead of restoring the guest. The corresponding system event payload marks standby at offset four. [Request and power-off implementation](https://github.com/uofw/uofw/blob/master/src/kd/power/powerSwitch.c#L2047) · [System event payload](https://github.com/uofw/uofw/blob/master/include/sysmem_sysevent.h#L140)

## Change

The user and 6.60 driver exports queue the request in the existing power worker. Power locks, system event vetoes, pending guest callbacks, volatile memory and outstanding graphics work can defer or block the transition. A successful request sends the standby flag, runs the shutdown preparation handlers and stops the guest and its devices. The browser returns to its launcher in each execution mode. Headless execution reports a normal exit. Another launch creates a cold runtime. The host launcher provides the boot entry point. The firmware shell, physical power-switch hold timing and hardware wake conditions remain outside the verified path.

## Verification

- The guest fixture failed with the missing driver export in JavaScript JIT and interpreter. After implementation it exercised the driver with a held power lock and a system event veto. The user import delivered the standby flag. The guest stopped after it consumed the callback, a power toggle could not resume that guest, and a new runtime cleared the previous guest memory. Existing power fixtures retained their suspend, resume and RTC alarm results.
- The build passed 1,147 unit tests and 12 web server checks. An isolated Chrome profile used a generated PSP ELF with real imports for controller sampling, vblank and the standby request. In main-thread, renderer-worker and split-worker modes, it launched from a local file, returned to the launcher on the guest's standby call, and then launched the bundled `sprite.pbp` demo on WebGPU. A variant calling standby at its entry point also returned to the launcher without a loading error. The Playwright CLI was unavailable offline. The browser checks used the installed Playwright Core package.
- The published `bcf5717b` exited normally through the headless entry point with the same standby-at-launch ELF in JavaScript JIT, interpreter and Wasm. The captured `power/power`, `power/volatile/lock`, `power/freq`, `ctrl/ctrl` and `ctrl/sampling/sampling` each passed in those three modes.
- After the concurrent Wasm compiler worker landed at `f5522d00`, the build passed 1,149 unit tests and 12 web server checks. Chrome repeated the standby, demo and immediate-standby sequence with the split-worker player and Wasm selected. The browser observed a dedicated compiler worker for each of the three guest launches.
- The six full JIT integration shards passed 809/811 with Deno 2.9.9 and macOS WebGPU. Results were 244/244, 113/114, 114/114, 113/113, 113/113 and 112/113. The two timing differences were the lower-priority thread's work during the second mono ATRAC decode in `threads/scheduling/callcosts`, and `[x]` in place of `[r]` with an unchanged return value in `ctrl/sampling/sampling`. Alternating five focused runs per revision reproduced both differences at `a169ef50` and `bcf5717b`. The earlier and later builds both passed sampling four times. They passed callcosts three and two times, respectively. [Earlier ATRAC results](2026-12-28-hle-headphone-jack.md) · [Earlier controller results](2026-12-28-hle-syscon-hold-switch.md)
- The pinned audit moves the user standby export from unregistered to partially implemented. It records 408 entries with 370 unregistered reference pairs, 10 local placeholders and 28 partial implementations. The verified driver alias is recorded separately in the firmware ledger.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
