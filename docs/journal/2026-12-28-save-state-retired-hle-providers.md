# Restore save states after an HLE provider is retired

## Problem

The Spider-Man 3 combat snapshot in slot 1 failed with `Invalid or incompatible save state` on the current browser build. The failure reproduced with the production worker before any VFPU benchmark instrumentation was enabled. Inspecting the decoder showed that the saved `sceNp` registration catalog contained a second provider that the current build had merged into its main `sceNp` implementation.

## Change

The [persistent state decoder](../../src/emu/persistent_state.ts) already keeps the current build's HLE registrations when restoring guest state. It now skips missing provider references owned by those superseded registration arrays. The regular reference validation still applies if guest state reads a retired provider directly. Native exports continue to bind by library and NID.

## Verification

- The save state regression failed on the original decoder and passed after the change. It checks that the current `sceNp` export remains available by NID and that a live reference to the removed provider still fails to restore.
- The web build completed. All 905 unit tests and 12 server tests passed. The server tests needed loopback access to open a temporary port.
- Chromium with WebGPU loaded the original Spider-Man 3 snapshot from slot 1 and resumed the scene without errors. No save files were rewritten.
- The change covers discarded registration metadata. It does not migrate guest state that depends on a provider or export absent from the current build.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
