# PSP USB still camera capture

## Change

- The eight still-image exports configure the standard or extended capture size, request a host JPEG, and report capture status and transferred bytes. Both blocking and asynchronous capture use the guest scheduler. Cancellation releases a waiting thread and invalidates the outstanding host request.
- The browser applies the guest's mirror, flip, and JPEG compression settings before encoding. A delayed shutter is scheduled in guest time. Save states retain the shutter and transfer state, and a restored capture requests a fresh host frame.
- The camera button remains the permission entry point. Capture reports a missing frame when there is no host connection. The numeric compression setting maps to the browser JPEG encoder and has not been calibrated against PSP hardware.

## Verification

- Guest regressions first failed on the missing firmware imports. The JIT and interpreter now capture a JPEG from the PSP fixture set through the host port, check asynchronous and blocking results, and exercise delayed shutter, cancellation, stale frames, short buffers and disconnect. A separate regression restores a pending shutter.
- The Chrome Playwright test first failed on the orientation of a synthetic video source. It now verifies the transformed JPEG pixels, requested dimensions and size budget. It also checks permission denial, cancellation of a pending request, and stopping capture on close. The run did not access a physical camera.
- Build, 835 Node tests and 12 local server tests passed. Four PSP JPEG and wait fixtures passed on the JIT and two passed on the interpreter. The PSP catalog has no direct still-camera fixture.
- The pinned audit reports 674 unresolved candidates, down eight from the video-transfer checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
