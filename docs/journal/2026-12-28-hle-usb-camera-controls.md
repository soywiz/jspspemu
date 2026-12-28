# USB camera orientation and zoom

## Change

- Implemented the camera reverse-mode and zoom setter/getter pairs (0x951BEDF5, 0xD5279339, 0xC484901F and 0x9E8AAF8D). Video requests carry the current flip, mirror and zoom settings to the host. A changed setting refreshes the request so an older JPEG cannot complete it.
- The browser applies zoom as a centered crop at the selected scale before drawing and encoding the requested JPEG dimensions. An in-progress still capture keeps its own orientation and format.

## Verification

- Both guest engines originally failed at the missing imports. They now pass checks for mode and zoom readback, range validation, active reconfiguration, and rejection of frames from a previous request.
- Chrome initially encoded an unzoomed image. The updated browser check captures a synthetic stream and verifies decoded JPEG pixels after orientation and zoom. This exercise used a canvas stream as the video source. Physical camera controls and resolution-specific hardware zoom limits remain unverified.
- Build, 862 Node tests, and 12 local server tests passed. The pinned catalog has no USB-camera control fixtures. The PSP audio-input and utility-dialog regressions passed on the JIT, and audio input passed on the interpreter. The pinned audit reports 626 unresolved candidates.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
