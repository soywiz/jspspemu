# Verify the street-to-park transition in Infected

## Verification

Restored an isolated slot 4 checkpoint in the European release (`ULES00338`) and continued from the opening street into the snowy park. Played through multiple waves with normal controller inputs. The score advanced from zero to 18,500 on the street before the next scene started. The park accepted camera movement and combat input. Saved the park in slot 3, restored it, and continued for another 540 vblanks. The game's own autosave after the transition was not verified.

Tested in headless Chromium on Apple Metal with 4× rendering, native-size textures, audio muted and the default Wasm compilation policy. The compiler worker was active and generated no JavaScript regions. The emulator reported no Wasm compilation failures. Two late street windows presented 800 images in 13.34 s and 1,000 in 16.68 s. The park after restoring the test state presented 540 images in 9.01 s, with a 19.18 ms maximum vblank interval.

## Remaining issues

The first street-to-park transition included a 656 ms vblank interval, and the first camera turn in the park included a 586 ms interval. The timing identifies where to profile the hitch. It does not isolate a cause. The game remains in `ingame` pending investigation of those stalls and coverage of the remaining campaign, sound and multiplayer.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
