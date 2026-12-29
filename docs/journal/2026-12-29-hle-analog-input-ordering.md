# Wait for the previous PSP analog capture

## Problem

The regular browser player confirmed that TalkMan calls `sceAudioInputBlocking` during Basic Conversation and reads the length from another thread. JSPspEmu suspended the caller through the new capture and returned busy if a previous capture was active. The [6.60 audio driver](https://github.com/uofw/uofw/blob/c82c4ba34114948ac5e0c67a8c5372ef7d9f8032/src/kd/audio/audio.c#L1587) waits for the previous DMA transfer before starting the requested one. The native driver also gives a distinct input-busy error. [Firmware audio definitions](https://github.com/uofw/uofw/blob/c82c4ba34114948ac5e0c67a8c5372ef7d9f8032/include/audio.h#L19)

## Change

An idle `sceAudioInputBlocking` request starts analog DMA and can reschedule without awaiting the new samples. If a capture is active, the import waits for that transfer before starting the next one. A competing analog capture gets `0x80260010`. Releasing or shutting down a waiting thread cancels its request. Save states retain the pending request and its guest wait. The 6.60 driver aliases use the same path. USB blocking capture still waits for the new recording.

The inventory now records the two reviewed public entry points as partial. It contains 528 pairs across 102 libraries with 238 partial implementations, 290 explicit unimplemented registrations and zero missing registrations. Exact startup scheduling cost, interactions with a simultaneous `sceAudioWaitInputEnd`, and active null-buffer discard remain open.

## Verification

- The new guest regression first returned zero from the idle blocking call and left the caller waiting on its own request. It now verifies the idle return, two separate PCM buffers, both 6.60 aliases, the input-busy return, explicit release, shutdown, and resuming a queued capture after snapshot restore on all three CPU backends.
- The first implementation returned the correct values in the captured PSP input fixture but failed its reschedule marker. A successful idle start now rotates the ready queue when another thread can run. The signed result check keeps error returns from rotating it. The five captured PSP audio cases pass on JavaScript dynarec, interpreter, and Wasm.
- The production build passed. All 1,475 unit tests and 14 local server checks passed.
- The browser player ran the European TalkMan build at Basic Conversation with Wasm and Apple WebGPU. It entered `sceAudioInputBlocking` five times and polled `sceAudioGetInputLength` 143 times. It delivered 35,200 samples at 11,025 Hz in 82 writes using synthetic speech. No browser errors or dialogs appeared. Recognition of spoken phrases and a physical microphone remain unverified.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
