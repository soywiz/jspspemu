# Confirm PSP photo saves and encode JPEGs in browser workers

## Problem

The European MotorStorm Arctic Edge release (`UCES01250`) passes a 928-byte screenshot request in mode 0 from its race photo menu. Its request specifies a 480 × 272 framebuffer at stride 512 and quality 100. JSPspEmu rejected mode 0 with `0x80110003`. PSPSDK describes this mode as saving after a prompt. PPSSPP `29f0a23` advances the screenshot state without saving an image. Jpcsp `00ac4d6` writes a file directly. [PSPSDK screenshot modes](https://pspdev.github.io/pspsdk/psputility__screenshot_8h.html), [PPSSPP screenshot dialog](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/Dialog/PSPScreenshotDialog.cpp), [Jpcsp screenshot dialog](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUtility.java#L2229-L2255)

## Change

Mode 0 copies the requested frame before opening the existing confirmation dialog. Acceptance writes the captured frame. Declining reports cancellation. Headless callers without a dialog responder also receive cancellation. Dismissal during a runtime transition lets the request be presented again if the session resumes. The utility checks that the original session still owns the request before writing its result.

The first successful browser prompt exposed a second issue. Accepting returned to the game without a photo because the CommonJS `jpeg-js` encoder tried to use `Buffer` inside the browser worker. JPEGs now use the worker's OffscreenCanvas encoder when available. Node retains the existing JavaScript encoder.

## Verification

- The guest regression failed at InitStart on the baseline. The updated JIT, interpreter and Wasm runs each verified acceptance, refusal, cancellation without a responder, and the original frame surviving a framebuffer change while the prompt was open.
- With the same quick-save, camera and render settings, choosing **Sacar foto** before the change returned to the game's photo controls. After the change it displayed the Spanish confirmation. Reloading the game initially left focus away from the player, so the quick-load hotkey only worked after focusing the player screen.
- In Chrome on Wasm and WebGPU, declining returned to MotorStorm's photo controls. With the JPEG fix, accepting wrote a 201,183-byte JPEG under `PSP/SCREENSHOT/UCES01250`. A read through the Memory Stick returned JPEG magic bytes and decoded to 480 × 272. The browser test used the game's first Festival race and its own photo menu.
- The dedicated-worker regression failed with a missing `Buffer` in Chrome and WebKit and passed in both after the fix. It decoded the written JPEG and checked the frame color. The installed WebKit `2412` executable ran the fixture because the Playwright-pinned `2413` executable was absent.
- The production build and type check passed. The unit suite passed 1,538 of 1,538 and the local server suite passed 14 of 14. Utility dialog sizes, status and abort, and `jpeg/mjpegcsc` matched their PSP captures on all three engines.
- The pinned inventory records 542 pending pairs, including screenshot InitStart and Update. Modes 2 and 3 still need the firmware's chooser and browse behavior. Physical confirmation timing and localized filename display on a PSP remain unverified.

![MotorStorm photo controls after pressing Cross on the baseline](images/2026-12-30-hle-screenshot-prompt/before.png)

![The emulator asks whether to save the same MotorStorm photo](images/2026-12-30-hle-screenshot-prompt/after.png)

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
