# Measure smaller canvas outputs and expose host graphics timing

## Canvas experiments

Repeated 600-vblank turbo replays of WipEout Pulse, Moa Therma White, on headless macOS WebKit. Used split workers, Wasm, a mobile viewport and xBRZ texture reconstruction. FSR, FXAA and other presentation filters were off. The experimental canvas pass used bilinear sampling while GE targets and the guest display stayed at 4×. The controls used the same saved checkpoint and inputs.

| GE resolution | Canvas output | Warm guest vblanks/s |
| --- | --- | ---: |
| 4× | 4× with pitch padding | 89.79–92.51 |
| 4× | 3× with pitch padding | 90.35–92.54 |
| 4× | 2× with pitch padding | 92.00–96.50 |
| 2× | 2× with pitch padding | 93.25–98.94 |

An independent pair kept the resolution of the visible image at 1920 × 1088 and removed the 128 hidden columns from the canvas backing texture. Its controls reached 88.24–91.83 vblanks/s, and the canvas without padding reached 89.44–91.34. Output at 3× and removal of pitch padding overlapped their controls. The 2× output yielded a small throughput gain with a smaller visible buffer. The player retains its existing presentation size. Physical iPhone performance remains unmeasured.

## Profiler change

`jspspemu.stopShaderProfile()` now includes `hostOperations`. It records the worker time to encode and submit a new canvas image and the wall time in synchronous framebuffer canvas reads. These timings are available without GPU timestamp queries. The optional GPU pass report separately identifies the framebuffer readback encoding and display resolve. A WebGPU submission can return before the GPU completes, and a synchronous canvas read can include earlier GPU work. Browser composition is outside these timings.

## Verification

- The regression first found no recorded host operations. With the instrumentation wired through the driver, it counts a new display submission once, ignores unchanged presents, records the readback and verifies a fresh profiler session starts empty. The production build, 1,808 unit tests and 15 server tests passed. The baseline regression run was bundled into a temporary directory, which made three independent TLS fixture checks fail because they resolve assets from the bundle location. They passed in the standard suite.
- Lines, triangles and triangle strips passed their Wasm PSP fixtures. The initial command used an incorrect triangle-strip selector. The bundled sprite demo returned display timing through the production browser API in headless WebKit and Chrome, recording 68 and 67 submissions respectively in the initial 1.2-second windows.
- Verified the normal browser console API in two four-second headless WebKit replays with 4× WebGPU. WipEout Pulse recorded 236 display submissions and five synchronous reads. The longest worker submission was 0.22 ms, the longest read was 35.46 ms and the longest sampled GPU blit was 0.55 ms. Silent Hill recorded 238 submissions and 12 synchronous reads. Its respective maxima were 0.26 ms, 16.68 ms and 1.12 ms. Profiling began before the replay loaded the checkpoint, so these windows include restore and first-use work.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
