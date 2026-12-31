# Verify the graphics worker layout for WipEout Pure

## Reproduction

Restored the European Vineta K grid at guest VBlank 4,283 and advanced 360 VBlanks with the same acceleration and steering inputs. Used 4× Apple WebGPU with xBRZ, explicit Wasm, and display post-processing disabled. Both browsers ran headless on macOS. Each launch replayed the checkpoint twice.

The first harness used a `mode` query parameter that labeled the run without selecting the unified layout. Its results are excluded. The corrected harness uses the player's `ge` parameter and asserts that a dedicated GE worker starts only for the split mode.

## Results

| Browser and pace | Split workers, repeat | Shared worker, repeat | Images presented, split / shared |
| --- | ---: | ---: | ---: |
| WebKit, normal | 51.11 FPS | 32.44 FPS | 356 / 195 |
| WebKit, turbo | 51.19 FPS | 35.64 FPS | 358 / 357 |
| Chrome, normal | 55.26 FPS | 39.32 FPS | 357 / 236 |

All six launches completed their requested VBlanks, with zero JavaScript dynarec compilations and zero Wasm failures. The shared worker produced fewer new images in normal mode. Even with the near-identical presentation counts in turbo, separate workers reached higher throughput. The default stays split for this disc. These are one paired launch per browser and pace, on one track and machine. Installed Safari and iOS are unverified.

## Shader trials

In independent alternating 4× turbo replays, skipping specular interpolation when the GE cannot supply a secondary color reached 50.46–53.02 FPS warm, against 51.42–52.59 in the controls. Computing both power-of-two repeat axes together reached 50.33–52.01 FPS, against 49.06–51.40. Each trial also had a cold interval of 798 or 830 ms on its first launch, several times longer than its nearest controls. Both shader trials remain outside production.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
