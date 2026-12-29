# Verify the first echo loop in Echoshift

## Result

The European v2.00 release (`UCES01313`) displayed the unsupported `scePspNpDrm_user.sceNpDrmSetLicenseeKey` notice at startup. Acknowledging the notice in the launcher led to the game's autosave dialog, title and level select. The first stage, A1, accepted directional input and replayed the previous route as a visible echo when the 30-second timer restarted. The 309,854,208-byte ISO moved from `@untested` to `ingame`.

## Verification

- Tested build `4cfbe6fd` using Wasm at 4× in headless Chrome with the Apple WebGPU adapter. The game presented about 30 FPS in A1. A 180-vblank sample with the echo active measured 16.69 ms median, 18.03 ms p95 and 18.79 ms maximum. The CPU worker recorded zero JavaScript dynarec compilations throughout the session.
- Quick Save and Quick Load restored both the live character and echo in A1 with the timer active.
- The startup notice remains reproducible. The test covered movement and replay of the first echo. Completion of A1, later stages and audible output remain unverified.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
