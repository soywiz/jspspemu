# Reset the virtual WLAN controller through Syscon

## Problem

`sceSysconResetDevice` was unregistered. The PSP export is `sceSyscon_driver/8CBC7987` from firmware 1.00 through 6.61. The pinned Jpcsp HLE method logs the request. Its lower-level handler restarts the WLAN controller for the command byte with bit 7 set, discarding the controller's packet buffers. The uOFW wrapper establishes that a nonzero WLAN mode sets bit 7 and that mode zero restores the saved WLAN LED command when it equals one. [Firmware export catalog](https://pspdev.github.io/psplibdoc/modules/syscon.prx_sceSyscon_driver.html) · [uOFW Syscon wrapper](https://github.com/uofw/uofw/blob/master/src/syscon/syscon.c) · [Pinned Jpcsp MMIO implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/memory/mmio/syscon/MMIOHandlerSyscon.java)

## Change

Implement the WLAN path in the driver library. Reset immediately drops the infrastructure lease, pending access-point association and ad hoc state using the same cleanup that handles physical radio loss. The controller can associate again after reset. Mode zero reapplies an explicitly enabled WLAN LED and leaves an established link alone.

This models the controller restart observed in Jpcsp. The TA-082 and TA-086 schematic identifies a dedicated active-low WLAN reset line, but the available Syscon firmware has no WLAN and cannot show the physical hold interval. PSP-wide, UMD and Bluetooth reset requests return an unsupported error. Invalid PSP reset modes get the firmware validation error. [TA-082 and TA-086 service manual](https://www.studocu.com/pt-br/document/universidade-de-sao-paulo/circuitos-eletronicos/sony-psp-1000-series-board-service-manual-ta-082ta-086-4th-ed/121312337) · [TA-096 controller source](https://github.com/uofw/uofw/blob/master/src/syscon_firmware/firmware_ta096.c)

## Verification

- The guest fixture failed at the missing import on JavaScript JIT and interpreter. After implementation it exercised a connected access point, a pending association, a fresh reconnection, an active ad hoc group, zero mode, an encoded reset byte and the invalid and unsupported device paths. It also checked the physical switch, power and callback counts.
- The two-console localhost relay fixture passed on both guest engines. A guest called Syscon while holding a real static LAN lease, reported a disconnected APCTL state, and released that lease for the other console to acquire. The build, 1,137 unit checks and 12 web server checks passed.
- Five captured network cases passed in JavaScript JIT, interpreter and Wasm. They cover AP scan, offline behavior, ad hoc APCTL and its initialization, and two PSPs on an infrastructure LAN.
- The six full JIT shards for the reset batch passed 808 of 810 cases with Deno 2.9.9 and macOS WebGPU. The results were 243/243, 113/114, 113/114, 113/113, 113/113 and 113/113. `threads/scheduling/callcosts` hit the previously reproduced ATRAC scheduling variance. `net/adhoc/pair/ptpsegments` coalesced one of eight sends that the capture delivered separately. Both cases passed on their first isolated retry on the same bundle. [Earlier ATRAC variance](2026-12-28-hle-kprintf-handler.md)
- The pinned inventory remains at 406 review entries, including 372 unregistered reference pairs. The `sceSyscon/8CBC7987` entry now points to the working WLAN path in `sceSyscon_driver` and records the remaining device behavior. A physical capture for the reset command is unavailable.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
