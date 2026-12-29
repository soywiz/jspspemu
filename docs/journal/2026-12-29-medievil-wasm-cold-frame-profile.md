# Profile the second vblank after a cold MediEvil restore

## Verification

Restored slots 4 and 5 in fresh Chromium workers with the published Wasm backend at 4× and normal playback, then restored them again in the warmed worker. All eight replays presented 118 frames in the 120-vblank measurement, generated zero JavaScript dynarec regions, and reported no Wasm failure or error dialog.

| Checkpoint | Cold replay | Longest cold interval | Reload replay | Longest reload interval |
| --- | ---: | ---: | ---: | ---: |
| Dan's Crypt | 2.082–2.091 s | 46.6–47.8 ms | 2.051–2.057 s | 24.3–25.2 ms |
| Graveyard | 2.072–2.076 s | 89.8–94.5 ms | 1.987 s | 22.7–25.1 ms |

The longest cold interval was the second resumed vblank in all four fresh launches. A run with per-vblank timing attributed 6.5 ms of the Crypt interval to synchronous GE calls. In the Graveyard it attributed 5.3 ms to GE calls and 2.2 ms to decoding guest regions. CPU profiles in separate diagnostic runs attributed about 30 ms of the Crypt interval and 63 ms of the Graveyard interval to the Wasm table dispatcher. Those samples identify the call site while the dispatcher is active. The samples alone do not measure V8 compilation time.

## Worker priming trial

The compiler worker instantiated modules in a separate table and called their entries with zero guest cycles. One variant primed every module and another primed modules requested by the resume profile. Replays presented 118 frames with zero generated JavaScript regions and zero Wasm failures.

In the Graveyard the longest cold interval was 93.0–93.3 ms for the control, 109.1–110.6 ms with every module primed, and 125.7–129.9 ms with profile modules primed. Dan's Crypt had one comparison per variant, at 47.4, 46.2, and 45.9 ms. The Graveyard regression ruled out priming on the compiler worker as tested.

## Headless comparison

Reusing the compiled cycle check for interpreted fallback dispatched two million integer instructions in about 29.8 ms against 30.7 ms for the existing path. The registers and the guest clock matched. The difference is small relative to the cold frame intervals, so the trial was discarded.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
