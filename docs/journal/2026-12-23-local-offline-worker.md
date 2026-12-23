# Replace stale local offline workers when the player is rebuilt

## Problem

The local server on port 8001 was offline. The unversioned service worker used network-first requests, but its offline copy could survive many rebuilds of the TypeScript bundles. The worker from before the save queue upgrade requested version 2 of `psp_storage_v2` after the current player had already upgraded it to version 3. Opening the card then failed with an IndexedDB VersionError. The separate installed-game library legitimately uses version 2. Changing it would leave the failing request untouched.

## Change

The [launcher](../../src/app.ts) registers an unversioned installation using the local build timestamp in the service worker URL. Changing the timestamp triggers a new installation even if the worker source is identical. The [installer](../../src/ui/pwa/service-worker.js) refreshes the whole local set in one Cache.addAll call, bypassing the HTTP cache and retaining the previous offline set on failure. The app, both emulator workers and the offline cache keep their original local names. Published URLs with a release revision keep their existing behavior.

## Verification

- In a disposable Chrome profile at `http://localhost:8001/`, launched Lights on WebGPU, saved slot 1, and changed only the cached CPU worker's open request to version 2. Reopening offline reproduced the exact 2 versus 3 error. Reconnecting and reopening once installed the new local build. Its cached CPU worker requested version 3. Lights then launched offline at 60 FPS and loaded slot 1. An independent offline run also opened the Cars Race-O-Rama ISO with both workers.
- [Browser storage checks](../../test/storageAliases.browser.ts) passed for a blocked upgrade, v1 file aliases, v2 to v3 queue migration, owner isolation and stale acknowledgements. No real Dropbox account or user database was changed.
- [Player tests](../../test/displayTest.ts) cover changing local timestamps and stable release URLs. [Server tests](../../test/serveIsolated.test.cjs) check that installation refreshes one complete unversioned set.
- The build, 628 unit tests, 12 server tests and all 33 distinct PSP I/O and savedata cases passed.

## Limits

An already offline installation needs one connected load to obtain the fix. The development timestamp comes from esbuild context creation. Edits within one running server still use its startup timestamp. The reproduction used an isolated cache, so the exact contents of the original profile remain unknown.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
