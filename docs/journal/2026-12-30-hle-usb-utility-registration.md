# Register USB peripheral drivers when Utility loads their modules

## Problem

The legacy and general Utility module APIs tracked USB module IDs without exposing their stopped drivers to `sceUsbGetDrvList`. `sceUsbGetDrvState` also reported `Stopped` for names absent from the registry. Games can distinguish these cases before starting a peripheral.

## Change

Link both Utility load and unload APIs to the USB registry. The selected modules register PSP Communication, microphone, camera and camera microphone, or GPS. USB accessory module ID 2 registers no peripheral row. The same driver can be backed by either Utility API or by a guest-registered descriptor. Its stopped row remains available while any registration is present. Starting and stopping a driver moves it between the lists in the order observed in the native registry. Saved states preserve the order, and saves from before this change recover the Utility registrations from the module IDs they already store.

Return `0x80243005` for a missing or empty driver name from `sceUsbGetDrvState`. The null pointer returns `0x80000103`. `USBBusDriver` remains queryable when stopped and is excluded from enumeration. This change tracks registry state. Physical PSP Communication transport and the firmware timing and error behavior of every Utility load and unload variant remain open.

## Reference and verification

- The original `usb.prx` and `usbpspcm.prx` from Ridge Racer and `usb.prx` and `usbmic.prx` from TalkMan establish the stopped registration on `module_start` and its removal on `module_stop`. Both native USB libraries returned the missing-name and pointer errors. The original Maplus `usbgps.prx` ran against the emulated USB registration APIs and established the exact `USBGps_Driver` spelling and lifecycle. The three comparisons ran on interpreter, JavaScript JIT and Wasm.
- Jpcsp at `00ac4d6` maps both sets of Utility IDs, and PPSSPP at `29f0a23` names the legacy modules. The camera and camera microphone names come from PSPSDK. A native camera module capture was unavailable. [Jpcsp Utility IDs](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUtility.java#L4634), [PPSSPP Utility IDs](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp#L75), [PSPSDK camera driver names](https://pspdev.github.io/pspsdk/pspusbcam_8h_source.html), [PSPSDK USB Utility module IDs](https://pspdev.github.io/pspsdk/psputility__usbmodules_8h.html)
- The new guest regression initially returned an empty list after loading the microphone. It now verifies Module and UsbModule imports, the scheduled load delay, started and stopped order, overlapping registrations, unload and error cases, and both USB libraries on each CPU backend. The persisted state test also restores the module-backed microphone row and unloads it after restore.
- The build passed, along with 1,701 unit tests and 14 server tests. Four PSP autotests covering module BSS, interrupt callbacks, thread callbacks and exit status passed on each backend.
- The complete JavaScript JIT integration run for this checkpoint later finished with 834 of 834 passing. It covered standalone WebGPU and network regressions as well as the PSP autotest catalog.
- The pinned inventory remains at 560 pending pairs, all registered. This change improves the behavior of existing exports.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
