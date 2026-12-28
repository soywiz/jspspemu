# USB camera video setup and blocking reads

## Change

- `sceUsbCamSetupVideoEx` reads the extended structure and maps its resolution, frame rate, and JPEG size to the existing host camera port.
- `sceUsbCamReadVideoFrameBlocking` and `sceUsbCamWaitReadVideoFrameEnd` complete on the next emulated frame boundary. They deliver camera bytes through the same bounded copy as polling. The driver reports a missing frame, and stopping video releases a guest that is waiting for a frame.

## Verification

- The guest regressions first failed on the missing extended setup import. Both now pass through the JIT and interpreter. They verify the host format request, deferred byte transfer, overlap checks, a short guest buffer, host disconnect, and stop during a wait.
- Build, 830 Node tests, and 12 local server tests passed. Four PSP wait, interrupt, and callback fixtures passed on the JIT and two passed on the interpreter. Three initial fixture selectors pointed to absent paths and were replaced with existing cases. The PSP catalog has no direct camera fixture. The new tests deliver frames through the host port without starting a physical camera.
- A concurrent test run exposed an existing USB timeout assertion that depended on the host running the JIT quickly. The connection test now gives the guest more time to connect and retains a separate short expiry case.
- The pinned audit reports 682 unresolved candidates, down three from the game data install checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
