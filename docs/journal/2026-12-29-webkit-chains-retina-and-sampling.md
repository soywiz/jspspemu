# Measure Retina output and render sampling in WebKit

## Display density

Restored the same Chains of Olympus menu state in headless WebKit with Wasm at 4×. The CSS viewport was 1512 × 880. Playwright set the device pixel ratio to 1 or 2. Captured the actual canvas and attachment properties inside the WebGPU worker. Both density settings used 2048 × 1088 color and depth attachments with one sample per pixel. The renderer's supersampling toggle and presentation FXAA were off.

| Device pixel ratio | FSR active | Canvas pixels, including pitch | Presented FPS |
| --- | --- | --- | --- |
| 1 | No | 2048 × 1088 | 29.8–39.2 across four controls |
| 2 | Yes | 3227 × 1714 | 27.6–32.0 |
| 2 | No | 2048 × 1088 | 34.4–35.6 |

At device pixel ratio 2, the player measured a physical output height of 1714 and enabled FSR. The row with FSR disabled overlapped the controls at device pixel ratio 1. In the first replay of each launch the recurring 3D GPU pass took approximately 14–18 ms across the tested settings. The second replay in each launch was slower at both densities. The experiment establishes the additional presentation work from FSR on a dense display. It does not isolate a universal FPS penalty from FSR or explain the 4× slowdown with native-size presentation.

## Pass timing

A separate diagnostic ended and reopened the 4× render pass at draw-group boundaries so WebGPU could timestamp smaller groups. The final group of eight blended meshes took about 18–19 ms in the split pass. A group of more than 300 opaque meshes took roughly 5 ms after splitting. The split forces additional attachment stores and loads and lowered overall throughput. Its times are unsuitable for addition or direct comparison with the original pass. The original pass remained intact in the player.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
