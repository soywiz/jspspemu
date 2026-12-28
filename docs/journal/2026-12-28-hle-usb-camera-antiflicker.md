# Apply PSP USB camera anti-flicker controls

## Change

The user and driver libraries now export the anti-flicker setter and getter. Both go through the same guest state as IOCTL commands `0x10` and `0x80000010`. Firmware checks distinguish an unstarted USB camera driver, a disconnected camera, an invalid output address, and an out-of-range mode. Standard video setup preserves the current mode. Extended setup reads the mode at offset `0x2c` and rejects values outside the three firmware modes. [uOFW USB camera driver](https://github.com/uofw/uofw/blob/master/src/kd/usbcam/usbcam.c) · [PSP firmware export list](https://pspdev.github.io/psplibdoc/modules/usbcam.prx_sceUsbCam_driver.html)

The browser retains the active video track and requests an exposure spanning whole light-pulse periods where the track supports manual control. It rounds to the device's supported exposure steps and respects the track frame rate. Disabling the PSP mode restores the track's original exposure settings. Pending changes apply in order, and rejected constraints leave capture available. The mode-to-frequency mapping follows the USB Video Class convention. The physical mapping and exposure behavior of a Go!Cam remain unverified. [USB Video Class 1.1 specification](https://www.usb.org/document-library/video-class-v11-document-set) · [MediaStream Image Capture exposure units](https://www.w3.org/TR/image-capture/#exposure-time)

## Verification

- Both guest fixtures originally failed on the missing getter export. The browser test originally failed on the missing exposure request. The final guest and Chromium fixtures pass. Chromium used a synthetic canvas stream with controllable exposure capabilities and verified real JPEG delivery, stale request handling, and exposure rejection on one stream.
- An existing fixture reused a standard video parameter buffer for extended setup. The reused word at `0x2c` became an invalid anti-flicker value under the firmware ABI. The fixture now initializes that field. The dispatcher fixture now expects the firmware's driver-not-started error for the recognized command.
- Build and browser-test type checking passed. After rebasing onto the concurrent Wasm update `88b6950e`, unit and server results were 1068/1068 and 12/12. The PSP captures `jpeg/decode`, `jpeg/csc`, `display/vblankphase`, and `power/power` passed on the JIT, interpreter, and Wasm.
- The comparison against PPSSPP `29f0a23` and Jpcsp `00ac4d6` gained two candidate registrations. The reviewed total is 433 pending pairs, including 399 unregistered candidates, 11 local placeholders, and 23 partial local implementations. The setter remains partial pending physical camera evidence.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
