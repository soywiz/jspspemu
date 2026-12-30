# Trim interface packet buffers in Ridge Racer's receive path

## Problem

The original European Ridge Racer network module invokes `sceNetIfhandle_lib/0xBFF3CEA5` before passing an incoming Ethernet packet to its protocol callback. The first call supplies a positive adjustment of 14. A flagged packet gets a second call with a negative adjustment of four. Both firmware interface libraries export the NID as `sceNetMAdj`. Jpcsp identifies the packet fields and signed adjustment, although its unimplemented handler's cross-fragment logic does not provide a reliable model. [Firmware library](https://pspdev.github.io/psplibdoc/modules/ifhandle.prx_sceNetIfhandle_lib.html) · [Firmware driver library](https://pspdev.github.io/psplibdoc/modules/ifhandle.prx_sceNetIfhandle_driver.html) · [Pinned Jpcsp interface code](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNetIfhandle.java#L491)

## Change

The two exports share the same in-place trim. A positive adjustment consumes bytes from the front and advances a partially trimmed fragment's data pointer. A negative adjustment consumes bytes from the tail. Completely consumed fragments keep their links and allocations with length zero. The packet header length follows the remaining data when the header flag is set. The trim validates the chain before changing it, and stops on a malformed or cyclic chain. `sceNetMCopydata` uses the same fragment reader and still stops once its requested span has been copied. Physical PSP validation for malformed fragments and packet metadata remains open. Both aliases remain partial in the audit. It lists 558 pending pairs with 254 explicit placeholders, 304 partial entries and no unregistered candidates.

## Verification

- The guest test initially failed with a missing import on JIT, interpreter and Wasm. All 22 focused tests now pass. The extended case checks trimming past a fragment boundary in both directions, trim amounts larger than the packet, unchanged queue links, the optional packet length field and a circular input.
- The diagnostic invoked the original Ridge Racer receive routine with two synthetic data fragments. An initial run reached the driver's frame-size check and discarded the packet because the synthetic interface limit was zero. Setting the fixture's interface MTU let the original routine reach the protocol callback. On all three engines the callback saw the first pointer advance by 14 bytes and the total length fall from 25 to 11. When the trailer flag was set, the original code also called the negative trim and the callback received seven bytes. This exercised the disc's actual receive routine and guest callback path. A full race and a physical PSP trace remain unverified.
- The production build, all 1,596 unit tests and all 14 local server tests passed. Each engine passed the PSP captures for PDP, loopback, paired basic communication, offline Inet and Ethernet address utilities.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
