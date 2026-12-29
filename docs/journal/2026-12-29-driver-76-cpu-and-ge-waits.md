# Measure Driver 76 CPU dispatch and GE waits at 1× and 4×

## Investigation

Replayed slot 4 in muted headless Chrome with the Apple WebGPU adapter, xBRZ textures and the dedicated Wasm backend. The two render scales alternated in one browser process. The first 60 vblanks primed the route. Each subsequent 480-vblank sample presented 479 frames using the same scripted steering and acceleration.

The CPU probe timed the outer execution call and its synchronous GE mailbox waits. Subtracting these waits gives the remainder of the CPU dispatch time, which includes interpreter work, Wasm, native-import helpers and any other waits inside the call. A separate GPU probe timestamped GE render passes during the lead-in and measured window. The CPU and GPU intervals overlap.

| Warm measure | 1× | 4× |
| --- | ---: | ---: |
| Wall time for 480 vblanks | 8.094–8.255 s | 8.793–8.841 s |
| Slowest 120 vblanks | 2.207–2.231 s | 2.518–2.530 s |
| Synchronous GE mailbox waits inside dispatch | 2.918–3.026 s | 3.340–3.459 s |
| CPU dispatch time outside those waits | 4.867–4.918 s | 5.036–5.179 s |
| GPU render passes including lead-in | 2.003–2.058 s | 7.021–7.037 s |

Turbo wall time was 8.123–8.144 s at 1× and 8.613–8.893 s at 4×. The scale difference appeared primarily in GPU pass time and in synchronous waits for the GE. The 1× run still spent close to three seconds on mailbox waits. These diagnostics add work to the emulation path. Their absolute frame timings varied from earlier replays without CPU instrumentation.

## Shader trial

A draw census found 337,554 eligible linear mesh draws on the warm route, all with the unscaled RGBA modulate texture function. A scratch pipeline specialized that combination while retaining the same byte arithmetic. Its first comparison was inconclusive as the two warm controls took 10.405 and 8.191 s. A second comparison disabled the draw census and alternated the original and specialized shaders.

| Warm measure at 4× | Original | Specialized |
| --- | ---: | ---: |
| Wall time for 480 vblanks | 7.872–7.904 s | 7.846–7.968 s |
| Slowest 120 vblanks | 2.137–2.163 s | 2.129–2.189 s |
| GPU render passes including lead-in | 6.265–6.268 s | 6.150–6.202 s |

Both trials presented 479 frames in every measured window. The small reduction in GPU pass time stayed inside the variation of the wall-time results, so the specialized color pipeline stayed out of production.

## Verification

All timing runs used the compiler worker and recorded zero JavaScript regions, Wasm failures or GPU timestamp errors. Driver 76 remains in the slow category.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
