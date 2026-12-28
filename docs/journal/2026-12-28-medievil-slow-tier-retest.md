# Retest MediEvil’s cold and warm replays at 4×

## Verification

Replayed Dan’s Crypt and the Graveyard from slots 4 and 5 in the current Chrome build at `f8bf96de`. The WebGPU backing store was 2048 × 1088, with Wasm and xBRZ textures. Restored at boot vblank 150 and repeated the same movement and camera inputs over 120 guest vblanks. Every run presented 118 frames during the measured playback window. The runs generated zero JavaScript CPU regions and showed no emulator error dialogs.

| Scene | Cold playback window | Warm playback window | Longest cold vblank interval | Longest warm interval |
| --- | ---: | ---: | ---: | ---: |
| Dan’s Crypt | 2.203 s | 2.065 s | 125 ms | 26 ms |
| Graveyard | 2.279 s | 1.987 s | 253 ms | 26 ms |

The longest cold gaps occurred before the second resumed vblank in both scenes. The CPU worker analyzed 5,491 and 4,772 regions in the two cold runs, against 183 and 101 in the warm runs. Total waiting on synchronous GE commands changed much less, from 312 to 289 ms in the Crypt and from 205 to 158 ms in the Graveyard. These are aggregate timings over the replay. The earlier profiling tied the cold deficit chiefly to code discovery and the interpreter running while the Wasm modules are assembled and installed. [Earlier cold profile](2026-12-28-medievil-wasm-resume-latency.md)

The warm runs are close to native pacing in these routes. The cold stalls still reproduce, and later levels and their camera transitions remain unverified. MediEvil stays in `5. slow`.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
