# Reserve the shared SRC channel through buffered Vaudio imports

## Change

`sceVaudioChReserveBuffering` (`0x27ACC20B`) now reserves the SRC channel through `sceVaudio` and `sceVaudio_driver`. The two libraries share the normal Vaudio reservation checks, PCM output, and release. The firmware selects a buffering flag in the common reserve routine. Its effect on queue depth and timing remains unverified, so both imports stay in the pending report as partial local behavior. The firmware catalog lists the two ME effect setup and parameter NIDs under `sceVaudio`. PPSSPP also lists them under `sceVaudio_driver`. [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceVaudio.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceVaudio.java) · [Firmware user library](https://pspdev.github.io/psplibdoc/modules/vaudio.prx_sceVaudio.html) · [Firmware driver library](https://pspdev.github.io/psplibdoc/modules/vaudio.prx_sceVaudio_driver.html)

## Verification

- The guest regressions first failed at the missing import. After registration, the first test deadline was still inside the thread delay's 10 µs scheduling overhead. The test now advances to completion and checks validation order, shared reservation contention, actual PCM submission at 22,050 Hz, and a release that waits for the queued PCM. The audio-frequency bundle passed 6/6 on the two guest backends it exercises.
- In a temporary fixture tree, replaced the little-endian `0x03B6807D` NID at file offset `0x2445C` in `tests/audio/blocking/vaudio.prx` with `0x27ACC20B`. The checkpoint returned `0x8002013A` for the newly selected import. The patched PRX passed on JIT, interpreter and Wasm against the unchanged normal-reservation capture. The modified fixture checks real loading and the common channel path. A capture recorded on hardware with the buffering flag set is still needed.
- The original `audio/blocking/vaudio`, `audio/sceaudio/reserve`, `audio/sceaudio/output`, `audio/blocking/depth`, and `audio/output2/frequency` captures passed on JIT, interpreter and Wasm. Build and 1,093 unit tests passed. The sandbox denied a local listen in the server suite. A local-port rerun passed all 12 server tests.
- The full JIT integration suite for the Vaudio change before the concurrent Wasm update passed 808 of 808 on Deno 2.9.9 with macOS WebGPU. The six shards passed 241/241, 114/114, 114/114, 113/113, 113/113, and 113/113.
- After rebasing onto the concurrent Wasm VRAM change `005004f1`, build, 1,094 unit tests, 12 server tests, and the modified PRX on all three engines passed again. The same five original audio captures and `cpu/delayslot/branch` passed in Wasm. The sandbox provided no WebGPU adapter for `gpu/depth/precision`. The rerun with GPU access passed.
- Captured the unmodified output of `audio/sceaudio/output` in a temporary build. The current and recovered fixtures and expected files are byte-identical. With the historical comparison settings, 1 of 168 lines differs today, compared with 21 at `c0f05289`. The residual differs by one 64-sample mixer block in the remaining-samples query. The current runner's existing timing allowance covers that difference and two thread reschedule markers.
- The pinned audit remains at 420 reviewed pairs, with 390 unregistered, 10 local placeholders, and 20 partial local implementations. The two buffered imports moved from unregistered to partially implemented. Of the 658 historical pairs, 644 now resolve.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
