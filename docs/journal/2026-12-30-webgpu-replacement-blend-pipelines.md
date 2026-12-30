# Reuse WebGPU pipelines for replacement blending

## Investigation

The European WipEout Pure Vineta K FEISAR grid restore used 33 GE draw pipelines over 160 guest vblanks in headless WebKit with 4× WebGPU, xBRZ, dedicated Wasm and GE workers, and post-processing disabled. Two pairs had the same raster, depth, and stencil state. One pipeline in each pair used additive blending with full source weight and zero destination weight. The other wrote the source color directly.

A scratch prototype asynchronously prepared the first 16 observed states during GPU initialization, with two requests in flight. All 16 were ready before the measured restore. Synchronous pipeline creation during the replay fell from 32 to 17, with the boot draw outside that count. The first-pass interval peaks were 201–220 ms with preparation and 211–293 ms in the controls. Warm throughput ranged from 27.8 to 31.7 FPS with preparation and 30.2 to 30.9 FPS in the controls. The results leave the startup benefit uncertain. The prototype stayed outside the player.

A separate prototype moved face culling to a shader branch and requested 25 pipelines across the same route. Its first-pass interval peaks were 192 and 893 ms. Warm throughput was 30.9 and 31.9 FPS. One capture matched the control pixel for pixel and the other differed. The player retains hardware face culling.

## Change

Use the unblended WebGPU color target and cache key for additive replacement blending. The alpha component already uses source replacement. The GE's draw parameters, color mask, depth and stencil settings retain their existing handling. Other blend equations and factors still select their own pipelines. [WebGPU blend state](https://gpuweb.github.io/gpuweb/#blend-state)

## Verification

The regression reproduced a blended descriptor on the baseline. The candidate reuses the unblended entry for explicit and default blend components on both numeric and serialized key paths. It checks that actual destination contributions and stencil writes still select distinct entries. The production build, 1,653 unit checks, 14 server checks, 86 real WebGPU edge checks, and five Wasm PSP fixtures for blending, depth, triangles, and stencil passed.

Two WebKit launches per build advanced 160 guest vblanks from the same checkpoint using the same inputs. The controls created 33 base pipelines and the candidate created 31. All four captured gameplay regions matched pixel for pixel. They each presented 156 frames on both passes with zero generated JavaScript regions and Wasm compilation failures. First-pass rates were 31.3–31.4 FPS in the controls and 30.5–30.7 FPS with reuse. Warm rates were 32.5–32.9 and 32.4 FPS respectively. First-pass peak intervals were 184–191 ms in the controls and 174–184 ms with reuse. The measurements establish fewer pipeline creations and leave a repeatable frame-rate or stutter gain unverified.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
