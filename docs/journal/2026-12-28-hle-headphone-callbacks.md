# Deliver headphone changes through PSP HPRM callbacks

## Problem

JSPspEmu exposes the headphone jack state and the Syscon GPIO callback. Both pinned HPRM implementations leave the separate kernel callback registration or removal inert. The Rust PSP SDK documents registration with an explicit slot or automatic selection and resolves the original and 6.60 driver imports. [Rust PSP SDK](https://docs.rs/pspsdk/latest/src/pspsdk/sys/hprm.rs.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/HLE/sceHprm.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceHprm.java)

## Change

Register and remove kernel callback UIDs in 32 shared HPRM slots. The virtual headphone jack sends a notification on each connection edge. The kernel callback manager handles the notify count, argument and execution in the owner thread. A slot whose callback was deleted can be allocated again. Removing a slot prevents later jack events from queuing notifications for that slot. Already queued notifications belong to the callback object.

The original user and driver exports share the same slots. The 6.60 driver NIDs are registered in the driver library. The older latch and device queries retain their existing library bindings. The notification uses the headphone bit documented by the successor Vita driver. Physical PSP notification masks, debounce behavior, exact failure codes and the difference between the two user removal entry points remain unverified. [PS3 PSP emulator export table](https://playstationdev.wiki/ps3/PSP_Emulation) · [Adrenaline driver NID mappings](https://github.com/TheOfficialFloW/Adrenaline/blob/master/cef/systemctrl/nid_table.h) · [VitaSDK headphone mask and delivery](https://docs.vitasdk.org/group__SceHpremoteKernel.html)

## Verification

- The regression fails at the missing registration import on the preceding revision. JavaScript dynarec, interpreter and Wasm now verify explicit and automatic slots, ownership, duplicate jack-state suppression, deletion and reuse, all 32 slots, removal aliases, and a save-state round trip with registered callbacks.
- A synthetic MIPS ELF opened through the normal headless loader registered two guest callbacks. Both received the virtual connection. After one removal, only the remaining callback observed the disconnection. The ELF exited on all three CPU backends.
- A portable save recorded with the previous HPRM driver alias restored on all three backends. A guest called the old driver latch import after restoration, and the 6.60 driver registration export remained available in the restored runtime.
- The production build, 1,227 unit tests and 12 serving tests passed. Six captured PSP callback cases passed on each backend, covering callback creation, checking, delivery, notification, deletion and thread ownership. The HPRM-specific events were exercised with the synthetic ELF and virtual jack.
- The pinned audit reports 423 pending pairs, comprising 332 unregistered imports, three local placeholders and 88 partial implementations. Two previously unregistered entries gained behavior. Five aliases outside that pending reference list enter the audit as partial local pairs.

## Investigation notes

- The first callback assertion read the result immediately after the check syscall suspended its caller to run a pending callback. Resuming the guest callback context completed the expected write. The initial restore test also reused import stubs created after the save. Rebuilding the fixture's guest stubs after restore makes it follow the restored syscall table.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
