# Keep the 4× xBRZ textures resident across GE submissions

## Problem

The Spanish Chains of Olympus menu presented 103 frames in 5.101 seconds at 4× compared with 267 in 4.442 seconds at 2×. Both clocks advanced in real time. There were no synchronous VRAM downloads. In a separate 2.2-second run the GE spent 1.81 seconds waiting on WebGPU fences.

## Investigation and change

Limiting fragment coverage temporarily isolated GPU work. Removing the repeat modulus on power-of-two dimensions made little difference. Turning off magnification only for draws missing a scaled image partially recovered performance, but lost filtering. Counting actual cache entries showed a 76,431,360-byte working set. With a 64 MiB limit the renderer scaled and evicted 1,512 images and skipped scaling on 320 calls in 2.74 seconds. A temporary higher limit stopped both behaviors. Clearing that cache before repeating the 64 MiB run mattered because cache hits never reconsider the limit.

Allow 96 MiB for 4× reconstruction, enough for four complete 512×512 images with their native rows plus 16 MiB of smaller textures. Keep the 2× reconstruction limit at 64 MiB. The existing per-submission protection and retirement after submission remain in force. The change allows up to 32 MiB more GPU cache space at render scales 3× and 4×. Larger scenes can still cycle through this cache.

## Verification

- A new fake GPU test failed on the fourth image before the change. It checks reuse, rejecting a fifth live image, least-recently-used eviction and deferred destruction.
- Build, 503 unit tests, 2 server checks, 60 WebGPU tests and 24 PSP graphics cases passed.
- A fresh launch with the new build kept all 29 images. No images were rebuilt, skipped or evicted in 37,600 scaler requests. Slot 1 presented 190 frames in 5.102 seconds (37.2 FPS) at 1920×1088 with both workers and xBRZ. The earlier run at 20.2 FPS used the same save point.

## Screenshots

Both captures use the same menu save and wait 2.7 seconds after the load helper returns. Smoke and lighting advance independently. The intended gain is frame rate with the same scaling settings.

![Before, Chains of Olympus main menu at 4× with xBRZ](./images/2026-12-21-xbrz-working-set/before.png)

![After, Chains of Olympus main menu at 4× with xBRZ](./images/2026-12-21-xbrz-working-set/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> sigue optimizando el menú de god of war, 7fps sigue siendo muy lento. mira qué dispara las descargas de VRAM que quedan y si esos render targets también pueden quedarse en la GPU

> haz que el emulador tenga una escala de 4x por defecto

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
