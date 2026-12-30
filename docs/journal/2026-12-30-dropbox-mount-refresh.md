# Refresh the Dropbox directory index when mounting the Memory Stick

## Problem

The persisted Dropbox index already stores a recursive directory tree, its cursor, and a 60-second freshness window. The mounted filesystem checked that window on every directory read. A long-running game could therefore block on Dropbox in the middle of a directory walk as soon as the cache expired. The launcher also checked for changes on startup and on ordinary focus changes.

## Change

Start the TTL-guarded refresh once at mount, alongside game loading. Directory reads wait for that first check and then use the current indexed view. A later mount or explicit sync can advance the shared cursor. Open mounts see the published changes and confirmed uploads through the same view. The launcher continues to flush queued uploads and retry failed operations. Normal page startup and focus events leave the index alone. A first mount builds the index, and a Dropbox cursor reset rebuilds it. Dropbox can paginate either a root listing or a delta. [Dropbox cursor documentation](https://docs.dropboxapi.com/dropbox-api/docs/detecting-changes)

## Verification

The two new assertions failed on the previous build. Reading a mounted directory at 60 seconds unexpectedly fetched a delta, and a mount with no directory reads scheduled no check. Both pass with the revised mount behavior.

The local European WipEout Pulse ISO completed repeated directory passes in headless Chromium and WebKit against a mock Dropbox account with 96 save folders. The launcher sent zero listing requests. The first mount used one recursive listing and one pagination request. A reopen inside the freshness window made zero listing requests. A reopen after the window made one continuation and showed the expected external replacement. Advancing the clock again on the open mount produced zero additional requests. No file contents were downloaded in these tests. Live Dropbox and its network latency were outside the browser runs.

The production build, all 1,713 unit tests, 14 server checks, and three Wasm PSP fixtures passed. The fixtures covered directory enumeration and savedata list IDs and timestamps.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
