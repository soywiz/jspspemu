# Apply the PSP camera's sensor and output resolution pair

## Change

The USB camera dispatcher now reads and writes the two-word resolution pair used by command `0x0C`. It validates each mode and checks that the output fits the selected sensor area. The output mode changes the virtual capture dimensions, and both requested modes remain available to the guest. The sensor choice is represented in the virtual camera configuration. It does not depend on changing a physical webcam's capture mode. [uOFW USB camera size table and resolution commands](https://github.com/uofw/uofw/blob/master/src/kd/usbcam/usbcam.c)

## Verification

- The new guest calls initially rejected the resolution-pair command on both engines. In the JavaScript JIT and interpreter the tests now read the initial pair, set two output sizes, check the live capture request, and confirm that invalid pairs and short guest buffers preserve the last valid setting.
- The build passed. Unit and server results were 1042/1042 and 12/12. The PSP captures `jpeg/decode`, `jpeg/csc`, and `jpeg/mjpegcsc` passed in both engines. No physical accessory was available for a direct resolution-pair comparison.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
