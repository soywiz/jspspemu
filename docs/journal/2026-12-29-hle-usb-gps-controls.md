# Apply PSP USB GPS receiver controls

## Problem

`sceUsbGpsGetInitDataLocation` was registered as unimplemented. PPSSPP leaves the destination alone and Jpcsp writes eight bytes of zero from its placeholder. The PSPSDK declares a four-byte output and three selectable locations. It also documents static navigation, cold reset, and the result for saving before assistance data is available. [PSPSDK USB GPS](https://pspdev.github.io/pspsdk/pspusbgps_8h.html)

## Change

The GPS module stores the guest's assistance-data location and exposes the public and firmware-driver imports. It defaults to Flash1 and preserves the selection in snapshots. The save operation on the current host position backend reports the SDK's no-init-data error. A host fix supplies no satellite assistance record. Cold reset drops the old subscription and obtains a fresh one. Late fixes from the previous subscription are discarded.

The static navigation flag affects the live position source and survives guest snapshots. The local filter holds position and heading below 1 m/s while drift stays within host accuracy, capped at 10 m. Disabling it immediately exposes the latest fix. Live host positions and filter history stay outside snapshots. A physical comparison of thresholds, receiver startup rules, and error mapping remains open, as do assistance file I/O and warm or hot resets. The additional reviewed GPS exports bring the inventory to 464 pending pairs, with 313 explicitly unimplemented and 151 partial.

## Verification

- The new guest regression initially failed with the unresolved-import error. It passes on JavaScript dynarec, interpreter, and Wasm and exercises the storage selector, exact output widths, real filtering and movement, cold reset, invalid selections, and the missing assistance result. The snapshot regression also checks that restoring the mode restores filtering and starts a fresh position subscription.
- On the rebased checkpoint, the production build, 1,393 unit cases, and 12 serving checks passed. The normal headless loader ran a MIPS ELF that exercised both GPS import libraries on each CPU backend. No captured GPS case was available in the pinned catalog. The captured VBlank interrupt, scheduler wake, and callback cases passed on all three engines against the new idle stack in `121b19a0`.
- Chrome supplied the mocked position and accuracy through its browser geolocation API. Changing the DevTools location override sent a loss-of-fix event between positions and correctly cleared the original pin. A separate consecutive-callback check then verified that stationary jitter stays pinned and a larger movement is reported through the same browser bridge.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
