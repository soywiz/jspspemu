# Retain more pending short color readbacks in FlatOut

## Reproduction

Replayed 600 guest VBlanks from the European first Single Race start grid at VBlank 2,932 on `03f15007`. Fresh Chrome sessions used Apple WebGPU at 4× and dedicated CPU, GE and Wasm compiler workers. Wasm compiled on demand from the start of each replay. All trials used the same acceleration and steering sequence. The game presents every other guest VBlank on this route.

The GE repeatedly packs a short RGBA8888 band at the same address before the CPU reads a word. Tracing found that the first two copies occupied the surface's two staging buffers. An updated snapshot then fell back to a synchronous canvas read when both maps were still pending.

## Change

Track the predicted rows through up to eight submissions on eligible narrow color targets. Allow up to two extra staging buffers capped at 16 rows each. Each copy remains associated with the immutable snapshot that supplied it. The extra mapped storage is at most 64 KiB per eligible surface at the PSP's 512-pixel host pitch. Other row sizes can still use the two original buffers and the usual synchronous read path.

## Alternatives and checks

The on-demand four-byte map reached 26.79–27.34 presented FPS against 27.49–27.51 FPS in the alternating controls. It still submits a separate copy on the game's read path. Expanding the pool to six regular buffers reached 28.86 FPS. Also allowing four-byte reads to await the existing probe at an active-list barrier reached 28.93 FPS. The bounded four-buffer trial reached 28.81 FPS and 60.16 guest VBlanks per second after the first 120 VBlanks. The six-buffer trial with bounded storage reached 28.64 FPS.

The new GPU regression failed with two available snapshots on the parent. It passes with four distinct colors from one burst of five submissions, and confirms that the fifth copy remains bounded. The local sandbox initially denied access to the WebGPU adapter. The test ran against the Mac's adapter with that access enabled. The production build, all 45 framebuffer restore regressions, 1,840 unit cases, 15 local server checks and four Wasm PSP rendering fixtures passed. The fixtures cover framebuffer copy, indexed sampling, render targets and RGB565.

## Packaged Chrome comparison

Alternated the parent and updated GE worker bundles on the same local build. The warm rate omits the first 120 guest VBlanks. The slowest window considers each full 60-VBlank window after that point.

| FlatOut render setting | Whole replay game FPS | Warm guest VBlanks/s | Slowest warm 60-VBlank window | Longest cold interval |
| --- | ---: | ---: | ---: | ---: |
| Parent, native textures | 27.47–27.48 | 57.02–57.26 | 53.63–53.77 | 152.73–157.34 ms |
| Updated, native textures | 28.85–28.86 | 60.18–60.21 | 58.95–59.20 | 153.94–154.19 ms |
| Updated, xBRZ | 28.61 | 59.94 | 57.95 | 153.16 ms |

All five runs presented 299 images and reported zero JavaScript dynarec compilations and zero Wasm failures. Both updated native-texture captures matched one control pixel for pixel. The other control reached a slightly different position on the track at capture time. The checks cover the sampled portion of one race.

A separate instrumented pair ran 360 VBlanks. The 1 × 2 synchronous color probes fell from 163 to 55. Total time in those canvas probes fell from 2,698 to 935 ms, and time in the guest's repeated word-read command fell from 4,858 to 4,393 ms. The GPU and CPU timings overlap. A generic host trace lacked the `readRegion` hook. Enabling the dedicated barrier hooks supplied the counts.

At 4× the packaged worker also presented 658 frames at 59.36 FPS in WipEout Pulse on Moa Therma White, with a 113.56 ms cold peak. The supplied Spider-Man 3 library replay presented 598 frames at 56.29 FPS with a 225.27 ms peak. Both recorded zero JavaScript dynarec compilations and zero Wasm failures.

## Execution metadata

- Date: 2027-01-02 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
