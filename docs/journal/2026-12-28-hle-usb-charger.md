# Model USB charging requests and loss of supply

## Problem

USB activation previously set the virtual charging state directly. The Power driver exports for enabling and disabling USB charging and the Syscon USB status command were absent. Firmware enables USB charging on supported models, returns the previous enable state, and turns charging off after it rechecks the supply signals five seconds after an unsuccessful poll. [Firmware Power worker](https://github.com/uofw/uofw/blob/master/src/kd/power/battery.c) · [Firmware Syscon USB command](https://github.com/uofw/uofw/blob/master/src/syscon/syscon.c)

## Change

The Power driver and USB activation now share the charger request. Explicit driver commands work with a powered virtual cable, and USB-session requests use the established bus and product state. The Syscon command controls the charge circuit, and the PSP-2000 status exposes the available USB supply bit for that circuit. The charger rechecks missing supply after five seconds on the guest clock. A restored supply before the check cancels it. Otherwise Power disables its request and reports status 3, while the charging predicate remains false. Switching to AC clears the supply-loss state. The changes register the original and 6.60 NIDs for the three operations. [Power driver aliases](https://github.com/TheOfficialFloW/Adrenaline/blob/master/cef/systemctrl/nid_table.h) · [Syscon aliases](https://pspdev.github.io/psplibdoc/modules/syscon.prx_sceSyscon_driver.html)

## Verification

- The guest fixture first failed because the original USB charging enable import was absent. JavaScript JIT and interpreter now verify the driver aliases, PSP-1000 rejection, cable power, battery charge level, AC precedence, the original and 6.60 Syscon imports, timeout cancellation and expiry, reconnection, and the charger timer through an in-memory save and restore. The existing USB session test also verifies that a driver disable survives cable reconnect until the guest requests charging again.
- A MIPS ELF used the normal headless loader with host cable and AC events. It verified the charge path, loss of supply via `sceKernelDelayThread`, and recovery after AC input in JavaScript JIT, interpreter and Wasm.
- Before the concurrent Wasm rebase, the production build, all 1,160 unit tests, and all 12 serving tests passed. Five captured PSP power, clock and volatile-memory autotests passed in each of the three CPU backends.
- The published `bf86e833` revision passed the production build, all 1,162 unit tests, all 12 serving checks, the charging ELF, and the five captured PSP cases in each CPU backend.
- The six full JIT integration shards on `bf86e833` passed 810 of 811 cases. In `threads/scheduling/callcosts`, the second mono ATRAC decode succeeded at about 700 microseconds, while the lower-priority thread's CPU share fell in the 50–90% bucket against the captured expectation of more than 90%. The same published bundle passed the case in isolation. [Earlier reproduction on both sides of the standby change](2026-12-28-hle-power-standby.md)

## Remaining checks

The virtual cable supply stands in for the firmware's Polestar and Syscon electrical signals. The modeled five-second recheck does not provide a physical capture of that signal mapping or of the asynchronous Syscon packet timing. Additional Syscon command values, USB enumeration, and USB data transfer remain pending. The audit reports 368 unregistered pairs, 10 local placeholders, and 36 partial implementations. The two Syscon command NIDs and the existing partial USB activation driver alias account for the three additional pending rows.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
