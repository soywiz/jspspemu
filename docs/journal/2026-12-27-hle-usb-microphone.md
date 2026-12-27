# USB microphone capture exports

## Problem

Games importing `sceUsbMic` could not start a capture or wait for PCM. The recovered checkpoint had seven exports. Two initialization handlers returned success without applying settings.

## Change

- Restored the five capture, poll, wait and length NIDs on the current audio input engine. USB capture uses the USB-specific validation errors and works without initializing `sceAudio` first. The firmware database lists the same NIDs under `sceUsbMic_driver`, which now shares the same exports.
- Kept a single active microphone request and used the existing guest clock, sample conversion, wait cancellation and disconnected-device silence. The idle wait yields through the standard HLE delay, which applies the scheduler's minimum of 210 microseconds.
- Left `45310F07` and `B8E536EB` unresolved. PPSSPP `29f0a23` logs both as unimplemented and Jpcsp `00ac4d6` marks them `HLEUnimplemented`. Gain handling and USB-specific capture races still need hardware verification.

## Verification

- A guest-stub regression failed on the missing USB NID before the change. It passed on the JavaScript JIT and interpreter with synthetic signed PCM, buffer bounds, polling, concurrent capture rejection, and both blocking forms. The test drives guest clock deadlines and drains the promise queue before checking the resumed guest registers.
- All 753 Node unit tests and five paired backend PSP audio fixtures passed (`input`, `output`, `reserve`, `datalen`, and `routing`). The local server tests needed a separate loopback-enabled invocation after sandboxed binding failed. `npm run build` passed.
- The reference audit reports 825 unresolved candidates, down from 830. Of the 235 entries from the recovered addition list initially absent on current main, 49 remain unresolved.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: `gpt-6.2-sol`
