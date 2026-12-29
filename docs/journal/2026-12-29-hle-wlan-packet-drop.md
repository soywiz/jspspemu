# Apply PSP WLAN packet loss to emulated traffic

## Problem

The WLAN and network-interface imports shared the configured drop rate and duration, while frames continued to pass through the relay. The pinned Jpcsp occurrence check returns false for every call. The firmware catalog places the 6.60 check in the WLAN driver and also lists the earlier driver and WLAN library exports. [Pinned Jpcsp implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceWlan.java) · [WLAN driver export history](https://pspdev.github.io/psplibdoc/modules/wlan.prx_sceWlanDrv_driver.html) · [WLAN library export history](https://pspdev.github.io/psplibdoc/modules/wlan.prx_sceWlanDrv_lib.html)

## Change

The driver check, ad hoc transports and infrastructure relay all consult the shared `sceNetIfhandle` configuration. An eligible packet can start a burst of losses. The emulator interprets the rate as a percentage and the duration in milliseconds, using guest time. A zero duration drops only the selected packet. Reconfiguration clears an active burst. The seeded loss sequence and the burst deadline are saved with the console, and the live relay callbacks are rebound by the HLE module constructor.

Dropped frames are accepted at the sending API and stay out of the receiving queue. This lets the guest transport observe packet loss through its normal timeout or retry logic. The firmware random sequence, exact rate limits, duration encoding and which hardware frame classes the PSP driver filters still need physical verification.

## Verification

- The new guest cases first failed on the missing drop-check import and the continued receipt of Game Mode frames. The first implementation run exposed a fixture assumption about the Game Mode info flag. That flag reports presence of a saved peer image. The test now compares the image and its reception timestamp to distinguish fresh delivery from a drop.
- Nine focused guest cases and three infrastructure relay scenarios passed across JavaScript dynarec, interpreter and Wasm. Guest UDP through the local WebSocket relay verifies loss in each direction and successful delivery after reconfiguration. Eight captured PSP cases passed on each backend, covering Game Mode, PDP, PTP, TCP and UDP.
- A MIPS ELF opened in the normal headless loader checked the WLAN driver revisions, the earlier WLAN library alias, rate readback, guest delay intervals and disabling on all three engines. The older unobfuscated driver alias also passed the focused guest tests. A portable snapshot restored an active drop window, the next random decision and the transport filter on every engine. A snapshot with the previous two-field configuration restored its original rate and duration and started a new loss window on demand.
- The production build, 1,372 unit cases and 12 serving checks passed. The pinned audit reports 458 pending pairs, 322 unregistered, 133 partial local behaviors and three local placeholders. The new driver check accounts for the added partial pair. The Jpcsp Java namespace entry still resolves to a different firmware library.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
