# NP Service guest memory pool

## Problem

Twelve of 160 locally scanned PSP disc titles import NP Service initialization and termination. Direct call sites in WipEout Pulse and Metal Gear Solid Peace Walker request pools of `0x4000` and `0x2800` bytes respectively. JSPspEmu returned an unresolved-function error on these calls. The pinned references expose this part of the ABI with placeholder or incomplete behavior. [PPSSPP reference](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp.cpp), [Jpcsp reference](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNpService.java)

## Change

`sceNpServiceInit` reserves guest RAM, `sceNpServiceTerm` frees that reservation, and `sceNpServiceGetMemoryStat` writes the pool capacity, idle peak usage and available bytes. The reservation has its own lifecycle, independent of NP Auth and Matching2. The exported IDs, three-word statistics layout and error family follow the PSP export catalog, Jpcsp and SDK error definitions. [Firmware exports](https://pspdev.github.io/psplibdoc/modules/np_service.prx_sceNpService.html), [Jpcsp reference](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNpService.java), [PSP SDK error definitions](https://docs.rs/pspsdk/latest/src/pspsdk/sys/error.rs.html)

The audit against the pinned references lists 532 pending pairs across 102 libraries. The two former NP Service placeholders now have partial local behavior. The statistics export enters the inventory as another partial implementation because both references previously treated it as a placeholder. This leaves 288 unimplemented pairs and 244 partial pairs.

## Verification

- The three new guest import tests returned `0x8002003a` before the fix. Afterward, the NP pool suite passed 9 of 9 tests. It checks lifecycle errors, failed allocations, actual partition usage, NP Auth independence and bounds on the statistics output across JavaScript JIT, interpreter and Wasm.
- A standalone PSP ELF loaded through the Node headless entry point exercised all three NIDs and passed on each backend.
- After rebasing onto the latest `main`, the build and all 1,512 unit tests passed. The server suite passed 14 of 14 after rerunning with permission to bind a loopback port. The captured `net/npauth/ticketparam`, `net/adhoc/apctlinit` and `utility/dialog/status` cases passed on all three backends. A physical PSP capture of NP Service itself remains pending.

## Remaining risks

The service remains idle. The PSP worker thread, stack and priority rules, exact firmware memory accounting and lifecycle error precedence still need hardware evidence. Online service requests remain unimplemented. Static imports establish game usage of the API, and authenticated in-game menus remain unverified.

## Execution metadata

- Date: 2026-12-30
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
