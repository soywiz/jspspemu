# Resume the running game when switching CPU backends

## Change

The CPU setting now captures the running PSP at a save-state boundary and restores the portable snapshot while starting the selected backend, before dispatching its startup thread. The transfer uses an in-memory buffer. It does not allocate a numbered slot, write a Memory Stick save state, or enqueue a Dropbox upload. The player remembers the selection once the new backend resumes. A capture failure keeps the original session. A restore failure retries the preceding backend with the captured buffer. Active relay sessions and games that switched to a different executable reject the capture through the state boundary or executable check.

## Verification

- The browser regression failed on the preceding build, which opened a restart confirmation. The bundled spinning cube preserved its guest frame counter and save slot selections across JavaScript dynarec, Wasm, and the interpreter. This passed in headless Chromium and WebKit with separate CPU and GE workers, and in WebKit with both the main-thread and renderer-worker configurations.
- In a separate Chromium run the demo opened from a local file, populated slot 4, and kept that slot through the engine changes. The European WipEout Pure disc preserved the Vineta K race at guest vblanks 4,413–4,415 in Chromium across the same three backends, with populated slots left in place.
- An injected capture failure preserved the original worker. Passing invalid snapshot bytes to the new worker caused its restore to fail and the original backend restored the genuine snapshot at the same guest vblank. The earlier attempt to simulate the failure by replacing the entire worker reply also caused renderer initialization to fail on retry, so the restore-failure check used the normal worker startup and error paths.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
