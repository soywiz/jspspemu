# Verify the opening ship in Patchwork Heroes

## Result

The European PSN release created its 25 KiB native save and entered the first story mission. The crew moved over the hull, opened the first cage and reached the retry prompt after a failed attempt. On retry, holding Circle while moving cut a 16-ton section off the ship. Quick Save and Quick Load restored the crew and the cut hull. [Control reference](https://www.siliconera.com/hands-on-patchwork-heroes/)

The 443,547,648-byte ISO moved from `@untested` to `ingame`. The test covered native save creation, the first ship and emulator save states. Mission completion, later stages and audible output remain unverified.

## Verification

Tested build `5112e2f7` with Wasm at 4× in headless Chrome with the Apple WebGPU adapter. During the first mission, 240 vblanks took 3,996 ms and presented 119 frames. Median vblank interval was 16.71 ms, p95 was 17.62 ms and the longest interval was 18.13 ms. The compiler worker remained active and tracked Wasm entries increased from 66,497 to 67,170. The CPU worker recorded zero JavaScript dynarec compilations. The player showed no unexpected error dialogs on the tested route.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
