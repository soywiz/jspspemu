# Power off a PSP title through the standby request

## Problem

The software standby import was absent. The pinned emulators leave standby unimplemented. uOFW shows the user and driver entry points queuing a standby request. It follows the suspend preparation sequence with the standby flag set, sends the standby callback, and powers off instead of restoring the guest. The corresponding system event payload marks standby at offset four. [Request and power-off implementation](https://github.com/uofw/uofw/blob/master/src/kd/power/powerSwitch.c#L2047) · [System event payload](https://github.com/uofw/uofw/blob/master/include/sysmem_sysevent.h#L140)

## Change

The user and 6.60 driver exports queue the request in the existing power worker. Power locks, system event vetoes, pending guest callbacks, volatile memory and outstanding graphics work can defer or block the transition. A successful request sends the standby flag, runs the shutdown preparation handlers and stops the guest and its devices. The browser returns to its launcher in each execution mode. Headless execution reports a normal exit. Another launch creates a cold runtime. The host launcher provides the boot entry point. The firmware shell, physical power-switch hold timing and hardware wake conditions remain outside the verified path.

## Verification

- The guest fixture failed with the missing driver export in JavaScript JIT and interpreter. After implementation it exercised the driver with a held power lock and a system event veto. The user import delivered the standby flag. The guest stopped after it consumed the callback, a power toggle could not resume that guest, and a new runtime cleared the previous guest memory. Existing power fixtures retained their suspend, resume and RTC alarm results.
- The build passed 1,147 unit tests and 12 web server checks. An isolated Chrome profile used a generated PSP ELF with real imports for controller sampling, vblank and the standby request. In main-thread, renderer-worker and split-worker modes, it launched from a local file, returned to the launcher on the guest's standby call, and then launched the bundled `sprite.pbp` demo on WebGPU. A variant calling standby at its entry point also returned to the launcher without a loading error. The Playwright CLI was unavailable offline. The browser checks used the installed Playwright Core package.
- The pinned audit moves the user standby export from unregistered to partially implemented. It records 408 entries with 370 unregistered reference pairs, 10 local placeholders and 28 partial implementations. The verified driver alias is recorded separately in the firmware ledger.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
