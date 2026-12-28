# Look up MP4 samples by presentation timestamp

## Problem

The demultiplexer exposed access-unit timestamps and sample information but lacked the import for looking up a sample by timestamp. PPSSPP logs the call as unimplemented. Jpcsp reads the second timestamp word and returns the current sample cursor. [PPSSPP MP4 module](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceMp4.cpp) · [Jpcsp MP4 module](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceMp4.java)

## Change

`sceMp4GetSampleNumWithTimeStamp` reads the high and low 32-bit words in the layout used by the existing MP4 sample information. It finds the nearest presentation timestamp at or before the requested tick and returns its decode-order index. It leaves the cursor and sample queue untouched. The emulator builds a sorted index on first use and reconstructs it from the track after restoration. The local lookup selects the earliest decode index on a tie and reports an invalid sample outside the presentation interval. A PSP capture is still needed to verify timestamp rounding, tie handling and boundary behavior.

## Verification

- The three guest regressions first failed at the missing import. After the change, all six MP4 guest cases passed. The added checks cover reordered AVC pictures, AAC timing, invalid pointers and handles, timestamps between samples, track boundaries and a lookup with an access unit already queued.
- A MIPS ELF opened a modified copy of the bundled AVC test clip through guest file callbacks and resolved the import through the headless loader. JavaScript JIT, interpreter and Wasm all located frames above the 32-bit timestamp boundary and returned the same high and low words through sample information. The initial probe used an o32 stack argument for track registration. Passing that argument in the fifth register according to the PSP syscall convention allowed the guest to register the track.
- The production build, 1,178 unit tests and 12 serving tests passed. Five captured PSP cases passed on each backend, covering MP4 AVC frame order, MPEG decode details and repeated decode, and the audio codec's basic and context calls. Those captures exercise adjacent playback paths. The timestamp lookup itself is covered by the guest regression and ELF.
- After rebasing onto the depth-clear change, the published build at `ad0dbe11` passed the same build, unit, serving, and ELF checks. The first combined run could not acquire WebGPU for the added `gpu/primitives/lines` capture. With local WebGPU access and Deno's `--unstable-webgpu` flag, all six PSP captures passed on each backend.
- The audit records 364 unregistered pairs, eight local placeholders and 40 partial implementations, for 412 pending pairs. `sceMp4/0xB4B400D1` moved from a reference placeholder to partial local behavior.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
