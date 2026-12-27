# TalkMan extended audio input initialization

## Problem

After the opening movie, TalkMan executed the unresolved `sceAudioInputInitEx` import. The HLE diagnostic identified the exact call as `0xE926D3FB`. Its ordinary audio input calls could not run successfully until the extended initializer set up the capture state.

## Change

The extended import accepts the six-word input parameter structure and enables the existing PSP audio capture path. It leaves capture uninitialized if the supplied pointer cannot hold the structure. The input path still supplies timed silence until a host microphone is available. The [PSP SDK declaration](https://pspdev.github.io/pspsdk/pspaudio_8h.html) defines the structure. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/master/Core/HLE/sceAudio.cpp) initializes its capture state immediately. [Jpcsp](https://github.com/jpcsp/jpcsp/blob/master/src/jpcsp/HLE/modules/sceAudio.java) accepts the same NID.

## Verification

The guest-call regression failed before implementation because the NID was missing. It now checks a rejected null pointer and successful initialization followed by a capture request. The build, 682 unit tests, and 12 local server tests passed. A fresh TalkMan launch in Chromium replayed the introduction, passed the formerly unresolved call, and reached the microphone instructions. The guest used `sceAudioInputBlocking` and displayed its pronunciation failure result while receiving silence. Speech recognition with a host microphone remains unverified.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
