# Resume the same PSP guest through Touch and Go

## Problem

The Touch and Go and wake-condition exports were absent. Pinned Jpcsp leaves both operations inert. The firmware runs Touch and Go through suspend preparation and resumes at once without commanding Syscon to suspend the device. The wake-condition setter supplies the initial value for the system-event payload. The pinned references also left the USB charging capability query inert, although the firmware reports a capability initialized from the hardware revision. [uOFW power switch implementation](https://github.com/uofw/uofw/blob/master/src/kd/power/powerSwitch.c) · [uOFW battery implementation](https://github.com/uofw/uofw/blob/master/src/kd/power/battery.c) · [6.60 export table](https://github.com/uofw/uofw/blob/master/src/kd/power/exports.exp)

## Change

The user and driver Touch and Go imports use the existing suspend and resume worker. The operation retains EDRAM and the guest runtime, skips arming a host RTC alarm, and immediately enters the resume sequence. The regular suspend and standby requests keep their separate transitions. Both revisions of the wake-condition setter now pass the stored word to the next guest suspend query. Interpreting the physical Syscon wake-source bits remains pending. The USB charging query and USB host power path now use the same capability in the PSP-1000 and PSP-2000 model descriptions.

## Verification

- The guest regressions first failed with absent wake-condition and USB charging capability exports. Both modes now verify the original and 6.60 wake-condition imports, the user and driver Touch and Go requests, suspended and resumed callback flags, one resume count per request, retained guest EDRAM, and waiter completion. The USB fixture distinguishes capability from actual charging before connecting a cable, while powered, and after deactivation on both emulated models.
- The published `8380b192` build passed 1,152 unit tests and 12 web server checks. A temporary PSP ELF executed through the normal headless entry point in JavaScript JIT, interpreter and Wasm. Its real imports requested Touch and Go, waited for completion and printed success only after reading an incremented resume count.
- Five captured PSP autotests passed in each of JavaScript JIT, interpreter and Wasm on `8380b192`: `power/power`, `power/freq`, `power/volatile/lock`, `power/volatile/trylock`, and `power/volatile/unlock`.
- The pre-rebase `dfda5fcc` build passed all 811 JavaScript JIT integration cases across six Deno WebGPU shards, including the paired networking tests. The concurrent rebase brought in the Wasm HI/LO accumulator change, and the published build was checked with the targeted runs above.
- The pinned audit records 407 review entries with 368 unregistered pairs, 10 local placeholders and 29 partial implementations. USB charging capability leaves the pending inventory as verified. The wake-condition import remains partial at the physical Syscon boundary. Touch and Go had no working handler in the pinned references.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
