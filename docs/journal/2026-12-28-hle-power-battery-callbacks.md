# Deliver battery and AC notifications to registered power callbacks

## Change

The emulator now notifies registered `scePower` callbacks when AC supply, low-battery status, or the integer battery percentage changes. The callback receives current flags through the normal ThreadMan queue. Multiple updates before polling retain the latest state and the guest notification count. The raw charging status returns the firmware's AC bit or the USB charging enum. The driver export reads the same status. [uOFW power callbacks](https://github.com/uofw/uofw/blob/master/src/kd/power/power.c) · [uOFW battery status](https://github.com/uofw/uofw/blob/master/src/kd/power/battery.c)

## Verification

- The initial fixture needed to run the guest callback context scheduled by `sceKernelCheckCallback`. After correcting that execution step, the interpreter fixture reproduced the absent AC notification. Both engines now execute the MIPS callback and check initial, AC, low-battery, coalesced percentage, and unregister behavior. The USB fixture checks the raw USB charging result.
- The PSP-3008 hardware capture shows an AC connect, disconnect, and reconnect with the expected AC flag and preserved percentage. It separately shows suspension and resumption notifications, a frozen system timer relative to the RTC, and volatile memory changed while VRAM and scratchpad were preserved. These observations constrain a future suspend implementation. The current change covers battery flags and status. [PSPBench hardware capture](https://github.com/SandstoneDev/PSPBench/blob/main/results/memmap/memmap_log_psp3008_b4.txt)
- Build passed. Unit and server results were 1064/1064 and 12/12. The PSP captures `power/power`, `threads/callbacks/callbacks`, and `display/vblankphase` passed on both engines. Hardware charging prohibition, battery detection, and the complete suspend path remain pending.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
