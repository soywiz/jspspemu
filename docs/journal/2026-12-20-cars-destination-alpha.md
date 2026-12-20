# Use WebGPU destination alpha for a read-only fog mask

## Problem

The first race in Cars Race-O-Rama issued 175 full-resolution color and depth copies per frame for one blended mesh. Checking whether this was another nonoverlapping screen grid ruled out that optimization. The draw has 1,308 indices, signed short positions, perspective and degenerate connectors. It can cover a sample repeatedly.

## Change

The GE adds source RGB weighted by destination alpha to destination RGB weighted by its complement. PPSSPP `cde820ca` maps both factors in `GPU/Common/GPUStateUtils.cpp`. Jpcsp `00ac4d6d` reads the same destination byte in both cases in `RendererTemplate.java`.

In `src/core/gpu/webgpu/commands.ts`, reuse the stencil-to-alpha pass once and let WebGPU blend against the current RGB. The new path disables attachment alpha writes so repeated fragments see the same stencil. It requires fast RGBA8888 with stencil testing off and the exact complementary factors. Precise blending, partial channel masks, dither and stencil updates keep the previous behavior. The older additive stencil-replacement case still updates both attachments.

## Checks and limitations

- The new unit case initially had no native pipeline. A Deno WebGPU scene with overlapping green rectangles on red originally made two feedback calls in fast mode. After the change it makes zero. Both modes return the expected three pixel colors.
- Build, 461 unit tests, two player/server checks, 52 standalone WebGPU tests and 35 PSP graphics cases passed.
- Chrome at 4× from slot 2 completed 37 final blits in 5.127 s before and 44 in 5.132 s after. The 6,475 full-screen color copies vanished. Nine other 2048×1088 copies remained. Transfers to main RAM still limit speed.
- Native blending rounds differently from the GE. The mean absolute channel change in a 310×280 area around the car was 0.17 on a 0–255 scale. The captures are a few hundredths of a second apart and include animated effects, so this is not a bound on pixel error.

## Screenshots

Same slot, car and camera on the first straight at 4×. The track timer is 4.99 s before and 5.02 s after.

![Before, Cars Race-O-Rama fog at Radiator Springs](./images/2026-12-20-cars-destination-alpha/before.png)

![After, Cars Race-O-Rama fog at Radiator Springs](./images/2026-12-20-cars-destination-alpha/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
