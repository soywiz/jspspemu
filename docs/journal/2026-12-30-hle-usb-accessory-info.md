# Report USB accessory information errors

## Problem and change

`sceUsbAccGetInfo` (`0x0CD7D4AA`) previously reached the unresolved-import handler. The PSP SDK describes an eight-byte output and separate errors for an invalid user pointer, an absent accessory and an unauthenticated accessory. PPSSPP returns success without device data. Jpcsp clears the eight-byte buffer and returns success. [PSPSDK accessory API](https://pspdev.github.io/pspsdk/pspusbacc_8h.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUsbAcc.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUsbAcc.java)

The public import validates the requested output range and uses the same accessory state as `sceUsbAccGetAuthStat`. Connecting the USB host alone leaves the accessory absent. A connected browser camera or microphone is an attached accessory without a verified PSP device record. Error paths leave guest memory unchanged. The inventory still marks the export partial because authenticated device records are unavailable.

## Verification

- The new guest tests failed with the unresolved-import result on dynarec, interpreter and Wasm before the change. All 35 camera tests passed afterward. The tests cover a null pointer, a kernel address, a short user range, an absent accessory, an attached browser camera and a disconnect, with a sentinel in each word of the output.
- A separate MIPS ELF loaded through the normal Node entry point checked the exact import, started the USB bus and camera drivers, and verified the detached errors and untouched output on all three engines. No connected physical PSP accessory was tested.
- The production build, 1,549 unit tests and 14 local server tests passed. The captured controller, utility dialog and audio error tests matched on all three engines. The pinned inventory retains 542 pending library/NID pairs and has no unregistered candidates.
- Read-only startup traces for 12 local titles observed ten games register a power callback. Metal Slug XX initialized Ad Hoc Matching, TalkMan registered two USB drivers, and EyePet Adventures polled the accessory status. Ace Combat Joint Assault and Phantasy Star Portable 2 imported the remaining Matching2 room calls without reaching them during startup. TalkMan imported `sceUsbMicInputInitEx` without calling it during the observation window.
- The unchanged baseline passed paired matching rejection, join ordering, vanishing-peer timing, power and AVC captures. The standalone `net/adhoc/timing` baseline timed out after 240 seconds. It reported state changes with zero sampled CONNECT, DISCONNECT or SCAN callbacks. Those callbacks are unrelated to the USB query and still require investigation.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
