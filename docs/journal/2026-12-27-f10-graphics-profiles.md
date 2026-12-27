# Cycle graphics profiles with F10

## Change

F10 and the Settings entry cycle through 4× with FXAA and FSR, 2× with Anime4K, 1× with Anime4K, and 4× with Anime4K. The shortcut respects dialogs, text input, modifiers and key repeat. Changing the profile updates the developer scale selector, persists the individual settings and sends the renderer the new filters and dimensions together. The FSR preset still follows the existing output resolution threshold.

The existing Anime4K x2 model now processes an opaque, cropped copy of the visible game frame. GE textures, VRAM and save states stay independent of the model. The same model still scales the launcher artwork with its original alpha. Shader pipelines and bind groups are reused while the input resolution stays the same.

## Verification

- Production build and 676 unit tests passed. The Deno presentation suite passed all three cases on the local WebGPU adapter. The new case compares both padding colors byte for byte and confirms that a source with zero stored alpha still produces a visible LCD image.
- Chrome with separate CPU and GE workers loaded the Lights demo, cycled the four presets during animation and continued to present. Anime4K output was 1920 × 1088 from 2×, 960 × 544 from 1× and 3840 × 2176 from 4×, excluding hidden canvas padding. The FXAA/FSR profile rendered at 1920 × 1088 and upscaled to the 1592-line viewport. The browser test checked profile labels, storage, key repeat and text input.
- The first deep-link browser test timed out because changing only the hash did not reload the player. Reloaded the document so its normal startup loaded the demo. The CPU-drawn Canvas 2D fallback continues to use its existing presentation path.

## Screenshots

The same frozen Lights demo frame in Chrome, from the 4× FXAA profile to 1× with Anime4K. The viewport was below the FSR threshold. At 1× the GPU draws fewer source samples, which is visible around the edge of the disc.

![Lights at 4× with FXAA](./images/2026-12-27-f10-graphics-profiles/before.png)

![The same frozen Lights frame at 1× with Anime4K](./images/2026-12-27-f10-graphics-profiles/after.png)

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
