# Set the PSP console nickname from Settings

## Change

Settings now shows the console nickname below Game Sharing. A fresh browser profile generates `Player` followed by six random digits and stores it in local storage. Edits trim surrounding spaces and accept up to 32 UTF-16 code units within the Game Sharing name field. The editor rejects an empty name and control characters. Game Sharing stays second, after Dropbox.

The saved nickname reaches both browser execution modes at launch and when edited during a game. `sceUtilityGetSystemParamString`, new Ad Hoc connections, and the sender and receiver in new Game Sharing sessions use it. Active network sessions keep their advertised name until reconnect. Loading a save state preserves the current console setting. Headless callers continue to configure their nickname through `Config`. [PPSSPP system parameter](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceUtility.cpp#L1582) · [Jpcsp system parameter](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUtility.java#L5052)

## Verification

- The browser regression verified the default format, persistence across reloads, validation of a blank edit, cancellation, saving with Enter, and the order of the Settings entries. Both browser Ad Hoc guests matched the captured PSP basic transcripts.
- Two isolated Chrome profiles discovered and completed Game Sharing over real WebRTC. The receiver listed `Ana-Host`, the host asked about `Léo-Guest`, and the transferred ELF started. The MIPS nickname probe read the old and new names through `sceUtilityGetSystemParamString` while the game was running in both the main-thread and split-worker player.
- The European release of Bomberman listed `Ana-Host` in the receiver, asked the host to send the game to `Leo-Guest`, and launched the received Bomberman program. Discovery used the existing Ad Hoc directory through a local test relay.
- The save state regression restored the obsolete nickname when the preservation step was disabled. The build, 1,554 unit tests and 14 local server tests passed with the fix. The pinned HLE inventory was identical before and after the change.
- The shared homebrew probe initially expected a zero transfer-specific result. The current utility reports success in the common result and `1` for the transfer result. Updating the probe verified successful shutdown and guest boot. The initial local server test could not bind a port in the sandbox. It passed when rerun with loopback access.

## Settings

![Settings before adding the console nickname](images/2026-12-30-console-nickname/before.png)

![Settings with the generated nickname on the third row](images/2026-12-30-console-nickname/after.png)

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
