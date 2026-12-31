# Keep a USB camera available after stopping video capture

At the EyePet Adventures badge photo prompt, disconnecting the browser camera made the guest call `sceUsbCamStopVideo`. The HLE handler closed the camera port and withdrew the connect button even though the game was still polling an activated USB device. The guest could detect the disconnect but had no way to detect a reconnect through the player.

Stop video capture through the same camera request update used when a still capture ends. A USB device that remains active offers a connection without requesting video frames. If the device is inactive, the port closes. PPSSPP stops frame capture and completes a pending read when this syscall returns. Jpcsp stops its video listener. [PPSSPP USB camera](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUsbCam.cpp) · [Jpcsp USB camera](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUsbCam.java)

## Verification

Two updated camera regressions failed before the change. They check the connection offer after a stopped inactive stream, the transition from a running stream to a connection without frames, and the final USB deactivation. The 41 camera and three still-camera checks passed, as did the full 1,785 unit tests, 14 local server tests and web build.

Restored the local European EyePet Adventures photo checkpoint in headless WebKit and Chromium with Wasm. In both browsers, the camera connected, disconnected and reconnected using the player button and an animated synthetic stream. The guest reported `0x222`, `0x212`, then `0x222`. The initial baseline hid the button after the disconnect and produced only `0x212` afterward. The game continued displaying its camera prompt with the device reconnected and did not ask for a frame. Taking the badge photo remains unresolved.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
