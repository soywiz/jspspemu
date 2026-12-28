# Dispatch private USB camera image controls

## Change

`sceUsbCamIoctl` (`0x1E958148`) applies brightness, contrast, saturation, sharpness, zoom, reversal, image effects, and exposure to the same virtual camera state used by the public setters and getters. The command's high bit selects a four-byte guest output. Writes to live controls update the streaming camera request. Unsupported commands return the USB camera's unknown-command error and preserve the guest argument. [uOFW dispatch table and export](https://github.com/uofw/uofw/blob/master/src/kd/usbcam/usbcam.c) · [PPSSPP command behavior](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUsbCam.cpp)

## Verification

- The new guest import failed on both CPU engines before the change with a missing NID. It now reads settings across both APIs, observes changed live camera requests, and checks malformed pointers and unsupported commands. The build, 1029 unit tests, and 12 server tests passed.
- The PSP captures `jpeg/decode`, `jpeg/csc`, and `jpeg/mjpegcsc` passed in both engines. These cover neighboring image paths. The private command fixture uses the virtual capture source, and no physical USB camera was available.
- The pinned PPSSPP implementation accepts several commands while ignoring their effects. The pending ledger retains the partially implemented export. Physical accessory startup and authorization, frequency compensation, and unimplemented controls still need separate device behavior.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
