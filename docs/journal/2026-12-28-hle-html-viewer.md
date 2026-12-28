# Open PSP HTML viewer requests in the host browser

## Problem

The HTML viewer recognized request sizes and reported memory pressure. A valid request with enough memory returned `ERROR_UTILITY_IS_UNKNOWN`, and the other three imports always returned `ERROR_UTILITY_WRONG_TYPE`.

## Change

Track the viewer independently from the other utilities. Reserve the 3.5 or 4.5 MiB guest workspace at launch, use the initial address or the home address, and release the allocation during shutdown. In the player, show the canonical HTTP or HTTPS address and require the user to open it. The link opens a separate tab with no opener or referrer. In headless mode, Circle dismisses the viewer. Either completed dialog action writes the common result expected by the pinned PPSSPP implementation.

The address read is bounded to 8,192 bytes. Invalid addresses, credentials and backslashes are rejected for browser handoff. The four imports remain partial. The host browser handles the page, while the firmware's NetFront rendering, tabs, downloads, uploads and browser heap usage are unverified. [PPSSPP viewer](https://github.com/hrydgard/ppsspp/blob/29f0a23d470b160606fe0c25f0f663baa3b8d226/Core/Dialog/PSPHtmlViewerDialog.cpp) · [Jpcsp viewer state](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUtility.java) · [PSP capture](../../data/pspautotests-disabled/tests/utility/dialog/htmlviewer.expected)

## Verification

- The new guest regression fails at valid initialization on the baseline. It covers both workspace sizes, allocation failure, concurrent Netconf, both address fields, unsupported URLs, status transitions and result bounds. An ELF exercises all four imports through the headless loader with Circle input. Both pass under the dynarec, interpreter and Wasm.
- Six PSP captures passed on each backend after integration. They cover HTML viewer behavior, utility sizes, status, abort, priority and the VFPU vector case. The HTML viewer capture measures allocation failure and independent state. It deliberately avoids opening a usable viewer on hardware.
- A portable state probe restored an active viewer on all three backends, dismissed it and verified that shutdown returned the 4.5 MiB allocation to guest memory.
- Chrome with the emulator worker loaded the same ELF from a fresh page. The confirmed action navigated to the local target in a second tab without a referrer or window opener. Escape completed the guest dialog without opening a tab. On the Sprite Sample, the existing dialog browser interactions passed with standard motion. Its confirmation animation assertion failed with reduced motion in both the baseline and this build.
- The production build, 1,200 unit checks and 12 serving checks passed after integrating the concurrent Wasm changes. The pinned audit reports 414 pending pairs, comprising 348 unregistered imports, four placeholders and 62 partial implementations.

The same ELF in both Chrome builds at 1200 × 808. The earlier build leaves the test screen blank when initialization fails. The current build presents the URL and the open and back actions.

![Previous player with the synthetic ELF's blank screen](images/2026-12-28-hle-html-viewer/before.png)

![Player showing the guest URL, browser link and back action](images/2026-12-28-hle-html-viewer/after.png)

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
