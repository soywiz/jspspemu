# Measure Silent Hill Shattered Memories in the snow in WebKit

## Reproduction

Booted the European ULES01352 release from a local CHD in an isolated WebKit session. Created a profile, completed the first examination and saved a portable checkpoint at guest vblank 28,651 after movement became available in the snowy lot. The diagnostic server stored the state locally. Replayed 420 guest vblanks after importing that checkpoint in each browser, with the same analog inputs. Used the Wasm compiler worker, separate CPU and GE workers, WebGPU and xBRZ textures. The backing store at 4× was 2,048 × 1,088, including the framebuffer pitch beyond the visible screen. Presentation filters were off.

| Browser and scale | First restore FPS | Warm FPS | Longest first / warm guest-vblank intervals |
| --- | ---: | ---: | ---: |
| Headless WebKit, 4× | 47.81 | 48.85 | 116 / 107 ms |
| Headless WebKit, 1× | 57.75 | 59.58 | 114 / 30 ms |
| Headless Chromium, 4× | 54.25 | 59.59 | 505 / 45 ms |
| Headless WebKit, 4× turbo | 47.83 | 48.75 | 123 / 103 ms |

All windows presented 417 images and reported zero JavaScript dynarec compilations and zero Wasm compilation failures. The 4× warm WebKit window took 8.54 seconds. The 1× window took 7.00 seconds. The full boot also recorded a 427 ms interval around the transition from the doctor's office to the snowy scene. That observation does not isolate a cause.

## Graphics work

In a 240-vblank warm trace without GPU timestamp queries, the GE predicted and staged 235 of 236 pitched downloads from `0x04170000` to `0x08bb4780`. The transfer reads 256 bytes per row for 256 rows at a source pitch of 2,048 bytes. The current native RGB565 path waits for the mapped staging buffer. The timed GE readback calls occupied 2.45 seconds and synchronous canvas reads above the capture threshold occupied 28 ms. CPU draw-sync waits above the threshold occupied 1.80 seconds. These host durations overlap.

A separate warm trace counted 639 texture binds overlapping the same RAM region. They read it as an indexed 256 × 256 texture. That reuse creates a GPU-to-RAM-to-GPU dependency, with packed RGB565 bytes reinterpreted as palette indices. The capture did not establish whether the guest CPU also consumes these bytes. The texture cache attempted about 71,860 xBRZ lookups and built about 2,450 reconstructed versions in the sampled intervals. A second trace with GPU timestamp queries added its own map work and presented at 45.13 FPS. Its wall times were kept separate from the trace without queries.

## Trials

| WebKit 4×, first 300 guest vblanks, 297 presentations | First FPS | Warm FPS |
| --- | ---: | ---: |
| Control | 47.66 | 48.83 |
| Texture upscaling disabled | 51.80 | 54.19 |
| xBRZ reconstruction at 2× and rendering at 4× | 47.85 | 49.27 |
| Predictive RGB565 staging disabled | 46.14 | 47.89 |
| Allow bounded fence groups to span presentations | 47.60 | 48.91 |

The 2× reconstruction trial and the wider fence groups did not substantially improve throughput. Disabling predictive staging was slower. Turning texture upscaling off helped but stayed below 60 FPS. The warm fence-group capture matched its control pixel for pixel. Screen captures varied even among repeated control passes, so the other captures do not establish visual equivalence. The prototypes did not enter production.

The no-xBRZ harness initially attached a timestamp query without installing the recording function and could not boot. Making the query hook opt-in fixed the harness. A later trace combined two probe variables with the same name. The corrected probe booted and recorded the texture reuse above.

The full Wasm and interpreter integration suites on the preceding code revisions each passed all 834 cases. The interpreter run included the canvas readback refresh change. Silent Hill remains in `5. slow`. The comparisons cover one playable segment and headless WebKit, with installed Safari and later areas still unverified.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
