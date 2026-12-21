# Compare WebGPU texture filters in Liberty City Stories

## Problem

The launcher exposes an alternative to xBRZ. Compare actual play under the two filters before considering a change to the default.

## Route and findings

Tested ULES00151 in a dedicated local Chrome profile with CPU and GE workers, JavaScript dynarec, Fast mode and a 1920 × 1088 output. Started the opening mission, saved slot 2 beside the car, pressed Triangle to enter, saved slot 3, then accelerated and turned toward Saint Mark's. A reload into slot 3 from a fresh page restored the vehicle and controls. The cold restore had brief audio underruns. Repeating the drive after warm-up presented 172 frames in 5.814 seconds at 98.7% guest speed. The audio probe then recorded no missing samples on either active channel in a six-second window.

## Filter checks

Reloaded slot 2 before each 4.6-second sample. In order, xBRZ gave 29.8 FPS, Catmull–Rom bicubic 29.6, scaling off 29.8, bicubic 30.0 and xBRZ 28.5. Other test jobs were running. A separate two-second trace confirmed the xBRZ scaler was accessed for 64 × 64 and 32 × 32 sources at 4×. Most lookups reused the four cached entries. The driver excludes mipmapped, VRAM and resident textures, so changing the filter cannot affect every visible surface.

After the integration run, repeated the drive from slot 3, waiting 3.25 seconds after restore, then holding Cross and Right for 4.6 seconds. Bicubic, xBRZ, xBRZ, bicubic gave 29.8, 30.0, 29.8 and 29.8 FPS with 99–100% guest speed. Captured the CSS-sized player after 1.8 seconds of input. Of 915,840 pixels at 1272 × 720, 119,463 had some change, but only 278 exceeded ImageMagick compare's 2% fuzz threshold. Timed input can also shift smoke and traffic between samples.

## Interpretation

The existing bicubic option uses a bounded sixteen-tap shader in src/core/gpu/webgpu/shaders.ts. It is worth trying on gradients. [PPSSPP describes a hybrid option](https://www.ppsspp.org/docs/settings/graphics/) for smooth surfaces. [MMPX](https://casual-effects.com/research/McGuire2021PixelArt/) targets 2× pixel art. Its behavior on mixed PSP content would need separate measurements. Neither new algorithm was added. Restored xBRZ and left the default unchanged.

## Limits

These short windows measure the rate of presentation near a 30 FPS cap. They cannot establish GPU headroom or guarantee a full playthrough. Classified this route as playable in the local ingame folder because the cold audio gap still warrants investigation.

## Screenshots

Both captures show the opening drive at 17:31 on the game clock. The first uses the default xBRZ, the second uses the existing bicubic option. These are comparison settings, with no change to the default.

![Before, Liberty City Stories at 4×](./images/2026-12-21-liberty-city-texture-filters/before.png)

![After, Liberty City Stories at 4×](./images/2026-12-21-liberty-city-texture-filters/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> además de xBRZ habría algún otro filtro de texturas adecuado para reemplazar xBRZ?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
