# Recheck the EyePet Adventures badge photo step

## Reproduction

Booted the European disc in a fresh muted headless Chromium profile. The run used Apple WebGPU, dedicated Wasm, native rendering and Playwright's simulated camera. Skipped the optional game data install, adopted an EyePet, and accepted the default name in the on-screen keyboard. The game presented about 30 FPS through most of the tutorial with zero JavaScript dynarec compilations and zero Wasm failures.

## Findings

The badge dialogue advanced to the PSP camera connection prompt. The game had activated USB product 0x282 for a second time. The emulator still reported its camera connected. The USB poll counter advanced by 547, and the final three polls each returned 0x222. The trace contained zero camera setup, video start or frame read calls. PPSSPP and Jpcsp describe the same connected and activated bits in their state models. The [earlier retest](2026-12-29-memory-stick-backslash-paths.md) also recorded the accessory authentication error.

The trace attached a function to the syscall manager instance. This prevented the photo checkpoint from serializing to disk. The save state error was caused by the probe, so the exact photo step was only verified in Chromium during this retest. The game remains in `2. hangs-ingame`.

## Execution metadata

- Date — 2026-12-30
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
