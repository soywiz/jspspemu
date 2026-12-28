# Detect removal and insertion of the virtual PSP battery

## Problem

Power's user imports always saw a battery, while the firmware separates the raw Syscon connector state from the battery worker's sampled state. The firmware returns `0x802B0100` when the pack is absent and `0x802B0101` while it detects a reinserted pack. The public battery update request wakes the worker for another poll. PPSSPP leaves this request without a handler and Jpcsp returns success without polling. [Firmware battery worker](https://github.com/uofw/uofw/blob/master/src/kd/power/battery.c) · [Firmware error codes](https://github.com/uofw/uofw/blob/master/include/power_error.h)

## Change

The host input can now report the virtual battery's physical presence independently of AC and USB supply. Syscon reports the live connector state, AC charging, and the low-battery flag on PSP-2000. Power polls through its guest clock, publishes removal to callbacks, and enters a detection interval before it exposes the pack's telemetry again. The guest can wake the poll through either battery update export. Requests during detection coalesce with the pending detection poll. The 6.60 driver queries share the user queries and their return codes. The lifetime query reports zero on AC, where there is no discharging estimate. [Firmware exports](https://github.com/uofw/uofw/blob/master/src/kd/power/exports.exp) · [Syscon aliases](https://github.com/uofw/uofwinst/blob/master/SystemControl/nid_660_data.c)

## Verification

- The guest fixture failed in JIT and interpreter because the original Syscon status export was missing. It now checks both library generations, immediate versus polled presence, the two error codes, callback flags, cancellation on a second removal during detection, and the background poll. The USB fixture checks an absent and reinserted battery with a powered cable and the different low bits on PSP-1000 and PSP-2000.
- A MIPS ELF used the normal headless loader with host presence changes injected through `setBatteryInfo`. Guest imports verified the missing and detecting errors, then recovered charging and battery telemetry in JavaScript JIT, interpreter and Wasm.
- The production build passed 1,158 unit tests and 12 serving tests. Five captured PSP power, clock and volatile-memory autotests passed in each of JavaScript JIT, interpreter and Wasm.
- The published `9aed1516` source passed all 811 JavaScript JIT integration cases across six Deno WebGPU shards, including paired networking.

## Remaining checks

The virtual worker uses the firmware's five-second normal poll and one 20 ms detection interval to sample the available virtual telemetry together. The firmware polls hardware commands in stages, so elapsed detection time on a real PSP can differ. The exact additional Syscon status bits and internal USB transition state remain open. The USB worker selects that state after rechecking Polestar register 2 bit `0x8000` and power-supply status bit `0x40` when it does not see either signal during USB charging. The USB host model has no matching register samples or hardware trace yet. The comparison against the pinned references still reports 368 unregistered pairs. The local review ledger includes firmware aliases outside that union.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
