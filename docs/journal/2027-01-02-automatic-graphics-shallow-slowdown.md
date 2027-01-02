# Keep 4× through brief shallow slowdowns

## Reproduction

Replayed 600 guest VBlanks of the first HIN race from the European Juiced 2 checkpoint at VBlank 12,915. The fresh desktop Chrome sessions used Apple WebGPU, xBRZ, separate CPU and GE workers, and demand-only Wasm. Fixed 1×, 2× and 3× runs averaged 56.87, 57.12 and 57.10 presented FPS. Two fixed 4× runs averaged 56.82–56.89 FPS with longest intervals of 160.04–162.19 ms. Both held about 60 FPS over the final 360 VBlanks. The final screenshots showed the same position, opponents and HUD, with different animated sparks from the barrier collision.

The released automatic mode could interpret three small deficits in its recent samples as a reason to select 2×. A sample with 28 VBlanks over 501 ms counted toward the transition despite missing less than one VBlank. Two initial automatic runs selected 2× around 2.5 seconds and averaged 56.30–56.42 FPS. One logged control recorded an extra 69.20 ms interval at the downshift. The fixed 4× replays recovered without changing scale.

## Change

Require three slow samples totaling at least six missed frames in the existing four-sample window, or six consecutive slow samples for a smaller sustained deficit. Two severe samples can still trigger immediately. The scale and filter sequence stays the same. Unit coverage includes timer jitter around a 28-VBlank sample, recovery to full speed, and a persistent 54 VBlanks/s playback case.

## Verification

Both added cases failed on the previous controller. The production build and all 1,840 unit cases passed. The sandbox prevented two server tests from binding to loopback in the initial run. The same server suite passed all 15 cases with loopback access.

Alternated the previous and packaged app bundles against the same CPU and GE workers. Each pass launched a fresh browser session and replayed the same 600 guest VBlanks. The distinct cold contexts compiled on demand and reported zero JavaScript dynarec compilations and zero Wasm failures.

| Route | Previous automatic mode | Updated automatic mode | Updated longest interval |
| --- | --- | --- | ---: |
| Juiced 2 late HIN race | 55.91–56.30 FPS, 2× after 2.5 s | 56.77–56.90 FPS, held 4× | 158.48 ms |
| Logan's Shadow deck fight | 55.22–55.58 FPS, 2× after 2.0 s | 55.50–55.59 FPS, 2× after 2.0 s | 227.66 ms |

The scratch controller kept 4× in both Juiced 2 trials. A first Logan's Shadow pair recorded lower overall throughput with the scratch controller while the unit run was active, despite identical downshift timing. The alternating packaged retest ran after the unit suite and recovered the original response. It still recorded a later interval of 93.78–94.80 ms at guest VBlank 234 of the replay.

A packaged WipEout Pulse replay of 600 guest VBlanks on Moa Therma White held 4×, presented 598 images at 59.25 FPS and reached a maximum interval of 119.15 ms. These checks cover the sampled routes in Chrome.

## Execution metadata

- Date: 2027-01-02 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
