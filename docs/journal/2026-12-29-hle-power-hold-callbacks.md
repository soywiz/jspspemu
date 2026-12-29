# Deliver Hold switch state to PSP power callbacks

## Problem and change

The sampled Hold switch reached the Syscon driver, but `scePowerRegisterCallback` delivered flags without `PSP_POWER_CB_HOLD_SWITCH`. The registered game callback now reports both Hold edges and includes the current Hold state when registering while the switch is engaged. During resume, the power service rebuilds the flag using the sampled switch state and the guest SDK version boundary from the 6.60 firmware. The controller routes power notifications independently of the guest's Syscon callback registration. A launch-scoped observer keeps the routing available when restoring a saved state.

The pinned PPSSPP and Jpcsp implementations provide the registration baseline. Jpcsp defines the Hold flag and uses an AC-only initial notification. The uOFW source shows the power service receiving the Hold edges from Syscon and applying the SDK check at resume. [PPSSPP power registration](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/scePower.cpp#L271) · [Jpcsp power registration](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/scePower.java#L377) · [uOFW Hold notification](https://github.com/uofw/uofw/blob/c82c4ba34114948ac5e0c67a8c5372ef7d9f8032/src/kd/power/powerSwitch.c#L2152) · [uOFW resume state](https://github.com/uofw/uofw/blob/c82c4ba34114948ac5e0c67a8c5372ef7d9f8032/src/kd/power/power.c#L715)

## Verification

- The MIPS regression first received `0x000010bc` while Hold was engaged. It now receives `0x400010bc` on each backend and covers switch release, repeated samples, battery notifications, save and restore, unregistration, and suspend and resume with SDK 6.00 and 6.60.
- The production build passed, along with 1,497 unit checks, 14 local server checks, and 12 captured PSP power and controller cases on each of JavaScript dynarec, interpreter, and Wasm.
- The standard disc loader ran the European Ridge Racer and WipEout Pulse builds on all three engines. Their own guest callbacks received `0x000010e4` at registration, `0x400010e4` on the injected Hold edge, and `0x000010e4` on release. With the same input on `543f546d`, Ridge Racer received only the registration callback. The first observer missed the callbacks because it used convenience argument properties absent from `CpuState`. Reading the PSP argument registers through `getGPR` identified the registered callback addresses.
- The reference audit retains 528 pending pairs across 102 libraries. The Hold source is an emulated controller input. A physical Hold capture and the full firmware callback mask remain unverified.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
