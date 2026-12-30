# Browse and overwrite Memory Stick screenshots through the PSP utility

## Problem

`sceUtilityScreenshotInitStart` rejected the two documented list modes with `0x80110003`. Mode 2 asks the user to confirm the capture and presents existing screenshots for overwrite. Mode 3 displays a list of existing screenshots. The pinned references handle automatic and continuous saves or advance dialog state without modeling these selectors. [PSPSDK screenshot modes](https://pspdev.github.io/pspsdk/psputility__screenshot_8h.html), [PPSSPP screenshot dialog](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/Dialog/PSPScreenshotDialog.cpp), [Jpcsp screenshot dialog](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUtility.java#L2229-L2255)

## Change

Use the existing system dialog picker for captures from the requested title directory. Browse mode lists PNG and JPEG files and displays previews without requiring a capture framebuffer. Confirmation followed by a selected overwrite uses the frame collected before the prompt. The chooser lists files of the requested format for overwrite and offers a new capture with the requested naming rule. An existing image is opened for replacement only after its filename is selected. Thumbnail requests travel over a dialog port and load only the selected entry and its neighbors. The port is closed when the guest dialog finishes or is dismissed.

## Verification

- The guest regression originally failed at InitStart with `0x80110003` on all three engines. The updated test exercises browse without a framebuffer, loading a preview from guest storage, declining a capture, and replacing only the selected PNG. It checks that a framebuffer change during the prompt does not affect the capture.
- Chrome at 2× and Spanish ran the same PSP ELF before and after the change with split CPU and WebGPU workers. The ELF wrote two known-color PNGs using the public screenshot imports before opening the gallery. The test read the rendered previews, replaced `amber.png` through the confirmation and picker, and verified the new green preview and the unchanged blue preview when reopening the list. The bundled sprite demo also launched with WebGPU.
- The build, 1,704 unit tests and 14 local server tests passed. Four PSP autotests covering Utility command sizes, status, abort and JPEG color conversion passed on interpreter, JavaScript JIT and Wasm. The two screenshot imports remain partially verified in the ledger. The exact PSP menus and return codes for every list operation have not been captured on physical hardware. The pinned inventory remains at 560 pending pairs, all registered.

## Screenshots

Both captures show the fixture's second framebuffer after it calls list mode. The blue diagnostic frame is the scene behind the picker. The PNGs contain solid colors so a stale or misdirected write can be detected by pixel comparison.

![Before, the blue fixture framebuffer remains after the screenshot list request is rejected](images/2026-12-30-hle-screenshot-lists/before.png)

![After, the screenshot picker opens with the amber and blue captures on the Memory Stick](images/2026-12-30-hle-screenshot-lists/after.png)

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
