# Average native PSP analog input frames

## Problem

TalkMan requests 7,040 mono samples at 11,025 Hz through `sceAudioInput`. JSPspEmu resampled the microphone directly to the requested rate and skipped the intervening native frames. The firmware's [DMA input thread](https://github.com/uofw/uofw/blob/c82c4ba34114948ac5e0c67a8c5372ef7d9f8032/src/kd/audio/audio.c#L1441) selects one channel from the native stereo buffer and averages groups of one, two or four signed PCM frames at 44,100, 22,050 or 11,025 Hz respectively.

## Change

Resample the host microphone stream to 44.1 kHz for analog capture. Apply the analog level adjustment and quantize each native frame, then average the group with the signed rounding of the firmware's arithmetic shift. Keep the existing DMA block boundaries for guest writes and length queries. USB microphone and camera capture still use one frame per output sample at their requested rate.

The initializer and its driver aliases remain partial because the physical analog transfer function and automatic level detector are unverified. Regenerating the pinned pending inventory produced 526 pairs across 102 libraries, with 290 explicit unimplemented registrations, 236 partial implementations and zero missing registrations.

## Verification

- The new guest regression first failed on JavaScript dynarec, interpreter, and Wasm with a sample of 8,192 where the firmware requires 16,383. It now verifies signed averages at both lower sample rates, completed DMA blocks, and memory boundaries through `sceAudioInputInitEx`, `sceAudioInput` and `sceAudioGetInputLength`.
- The production build passed. All 1,472 unit tests and 14 local server checks passed. The five captured PSP `audio/sceaudio` cases (`input`, `datalen`, `output`, `reserve` and `routing`) passed on each of the three CPU backends. The selector requires individual fixture names, so the first directory-only selection was rejected before running a fixture.
- The complete JavaScript dynarec integration run on this checkpoint passed 825 of 825 cases, including 681 PSP fixtures and 144 standalone checks.
- The normal browser player loaded the European TalkMan disc and restored its Basic Conversation state on Apple WebGPU with the Wasm backend. At a 48 kHz host microphone rate, five guest requests produced 35,200 samples in 88 writes at 11,025 Hz. Each write used four native frames per guest sample. The peak PCM magnitude was 14,099, and the player reported no browser errors or dialogs. The trace used synthetic speech and established PCM delivery. Phrase recognition and a physical microphone remain unverified.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
