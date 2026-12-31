# Decode Wasm regions and encode short immediates with less work

## Investigation

Replayed the same 244 Wasm compiler requests previously captured during the first Crypt restore in the European release of MediEvil Resurrection. The capture contains 120,611 guest instruction words and 18,910 entry points. A new Node profile on `8ec0a8be` ranked block emission, memory access emission, and module packing highest, with 222 ms of combined self time in signed and unsigned LEB128 encoding across 16 passes. The profile also attributed 143 ms of self time to the region compiler's outer loop.

## Change

Write common short LEB128 immediates and lengths directly. Keep the existing loop for longer encodings. Decode the immutable instruction words by index and find back edges in the same pass. Back edges still select the inline store path for guest loops.

An independent linker trial reused static fields and appended exit sequences directly to their suffix array. In WebKit its first pass through actual engine compilation took 200–203 ms. The two retained changes together took 201–202 ms in the same comparison, so the extra linker edits stayed outside the shipped build.

## Compiler replay

| Initial pass over the fixed inputs | Control | New compiler |
| --- | ---: | ---: |
| Node, emission | 233 ms | 223–225 ms |
| WebKit worker, emission | 174–178 ms | 160–162 ms |
| WebKit worker, emission and engine compilation | 216–220 ms | 201–209 ms |

Each candidate and control emitted the same 244 valid modules. The emitted bytes and ordered entry lists had identical checksums for both the shared-memory route (6,016,268 bytes) and the memory-bus route with observed fetches and tail links disabled (3,755,766 bytes). Changing the compiler source advances the browser artifact fingerprint. Cached artifacts from the earlier fingerprint will be rebuilt on demand.

## Game replay

Loaded the authorized local CHD and restored guest vblank 44,900. Each pass advanced 140 vblanks while moving forward during vblanks 40–129. Used 4× Apple WebGPU at DPR 2, native-size textures, separate CPU, compiler and GE workers, and display post-processing off. All passes presented 138 images with zero generated JavaScript regions and zero Wasm failures.

| Engine and mode | Longest cold interval, control / new | Warm FPS, control / new |
| --- | ---: | ---: |
| WebKit, normal | 177–180 / 170–185 ms | 58.97–58.98 / 58.88–58.99 |
| WebKit, turbo | 174–176 / 164–169 ms | 76.51–76.59 / 75.68–76.99 |
| Chromium, normal | 168 / 165 ms | 59.10 / 59.10 |
| Chromium, turbo | 162 / 161 ms | 95.37 / 97.85 |

All six warm pairs differed by at most one pixel in the 1080 × 550 game crop. Five of six cold pairs matched exactly. One cold WebKit candidate ended with the camera farther back in the same corridor. Its subsequent restore matched the control. Earlier tests had also observed cold-only camera variation on the same route. The fixed-input byte audit is independent of host timing. The cold hitch is still visible and installed Safari remains untested.

A separate WebKit trace placed 79–80 compiler requests around the first frame in each launch. Their summed emission duration fell from 147–156 ms to 133–135 ms. The longest individual synchronous emission fell from about 6.0 ms to 5.5–5.6 ms. The first vblank gap measured 178–179 ms in the two controls and 173–177 ms with the change. Compiler work overlaps guest execution and engine compilation, so the emission savings and vblank measurements describe different intervals.

## Verification

The LEB128 test checks canonical signed and unsigned byte encodings across size boundaries. The region test checks that request decoding bypasses the typed-array mapping and that compact stores remain disabled for a region with a backward edge. That test failed on the control and passed with the change. All 181 focused CPU cases, 1,767 unit tests, 14 server checks, and eight selected PSP integration cases in each of Wasm and the interpreter passed. The production build passed.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
