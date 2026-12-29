# Apply PSP camera white balance to video capture

## Problem

The USB camera ignored the white-balance word in both video setup structures. The `sceUsbCamIoctl` dispatcher rejected the corresponding set and get commands. The firmware maps command `0x0F` to the four white-balance values used by video setup and returns the camera's configuration error for values outside that range. [uOFW USB camera driver](https://github.com/uofw/uofw/blob/master/src/kd/usbcam/usbcam.c) · [PSPSDK USB camera types](https://pspdev.github.io/pspsdk/pspusbcam_8h.html)

## Change

Standard setup reads the mode at offset `0x0C` and extended setup at `0x18`. IOCTL `0x0F` updates the same setting through either firmware library, and `0x8000000F` returns it as a 32-bit value. The IOCTL checks driver initialization and accessory attachment. Invalid mode changes preserve the active camera request.

The browser applies the selected mode on capture tracks that expose the corresponding controls. The daylight, fluorescent and incandescent presets use representative temperatures of 5500, 4200 and 3000 K, rounded to the track's available range and step. The browser applies white balance and anti-flicker serially and retains both settings as it changes either one. Automatic mode releases a preset, and a rejected constraint leaves capture available. Physical Go!Cam color processing and unnamed or raw IOCTL hardware commands remain open. [MediaStream Image Capture constraints](https://www.w3.org/TR/image-capture/#mediatrackconstraintset-section) · [Daylight white balance reference](https://gdlp01.c-wss.com/gds/5/0900007485/01/D30_Hardware.pdf#page=69) · [Fluorescent and incandescent white balance reference](https://chsv-origin-onlinemanual.nikonimglib.com/d7500/en/16_white_balance_01.html)

## Verification

- The guest regressions initially returned the unknown-command error for white balance on all three CPU backends. The final focused run passes 32 camera and three still-capture cases. A separately built MIPS ELF loads through the usual Node entry point on each backend, observes the state through both library names and transfers a valid synthetic JPEG using a blocking guest read.
- The extended Chromium regression initially received no white-balance constraint. The final run captures and decodes JPEGs on a synthetic canvas stream. It keeps both manual controls applied through independent changes, restores auto white balance and delivers a frame after a rejected preset. Playwright's CLI package was unavailable in the local npm cache. The repository's installed Playwright library drove the same Chromium test in a loopback browser session.
- The production build, 1,355 unit cases and 12 serving checks pass. Six captured PSP fixtures pass on JavaScript dynarec, interpreter and Wasm, covering JPEG decode and color conversion, VBlank timing, GE callbacks and power. The pinned references include no Go!Cam white-balance capture.
- The audit total stays at 445 pending pairs, with 323 unregistered, 119 partial local behaviors and three local placeholders. White balance extends the existing partial `sceUsbCamIoctl` import.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
