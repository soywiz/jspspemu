# Track the missing Attica frames before scanout

## Reproduction

Replayed 600 guest vblanks after restoring the same European Chains of Olympus combat checkpoint in headless WebKit and Chromium. Each browser used dedicated Wasm, native-size textures and the Apple WebGPU adapter. FSR, FXAA and frame generation were disabled. Recorded each guest framebuffer flip, each presentation, wall time inside guest thread steps and elapsed time waiting for GE list or draw synchronization. Those timings overlap when a GE wait allows another guest thread to run.

## Warm measurements

| Browser and scale | Guest flips | Presented images | FPS | Guest thread step time | GE wait time |
| --- | ---: | ---: | ---: | ---: | ---: |
| WebKit 1× | 507 | 507 | 50.53 | 8.03 s | 2.17 s |
| Chromium 1× | 599 | 599 | 59.83 | 5.76 s | 2.25 s |
| WebKit 4× | 428 | 428 | 42.56 | 7.46 s | 2.82 s |
| Chromium 4× | 556 | 556 | 55.53 | 5.24 s | 4.65 s |

The counts also matched on each first pass. Presentation could lag the guest flip for part of a vblank and caught up within each sample. At native scale the warm WebKit replay spent about 15.8 ms in guest thread steps per presented frame. Chromium spent about 9.6 ms. These wall times include up to 0.48 ms per frame in synchronous mailbox calls. They include host scheduling and the instrumentation itself, and do not isolate Wasm machine-code execution. The measured difference still favors CPU-side investigation at 1×.

## Scalar emitter trial

The control warmed up to 42.37–42.63 FPS during a separate sequence of 480-vblank WebKit tests under heavier host load. Consecutive scalar FPU arithmetic under one control-mode test warmed to 43.07–43.20 FPS. Also retaining the preceding result in a Wasm local reached 40.97–42.11 FPS. The first-pass readings overlapped or fell below the control. Both versions ran outside production. The result gives no basis to expand the scalar code generator for this scene.

## Verification

All comparisons completed with zero Wasm failures or JavaScript dynarec compilations. They leave the sustained 60 FPS target open.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
