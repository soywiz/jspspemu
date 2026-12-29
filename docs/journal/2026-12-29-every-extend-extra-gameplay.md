# Verify the opening Arcade round in Every Extend Extra

## Result

The European release created a player profile and entered the first Arcade round from the single-player menu. The ship responded to directional input, stock and the countdown changed during play, and the game offered a continue when stock reached zero. The session returned to active play. Quick Save and Quick Load restored the round, including its timer and stock.

The 458,162,176-byte ISO moved from `@untested` to `ingame`. The test covered the first Arcade round and emulator save states. Scoring chains, later rounds, multiplayer and audible output remain unverified.

## Verification

Tested build `5112e2f7` with Wasm at 4× in headless Chrome with the Apple WebGPU adapter. A 240-vblank gameplay window took 3,995 ms and presented 120 frames. The median vblank interval was 16.71 ms, the p95 was 17.71 ms and the longest interval was 18.66 ms. The compiler worker remained active and tracked Wasm entries increased from 9,194 to 9,262 during that window. The CPU worker recorded zero JavaScript dynarec compilations and the player reported no emulator errors.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
