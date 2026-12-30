# Keep the Dropbox directory cache fresh across page reloads

## Problem

The [incremental Memory Stick index](2026-12-30-dropbox-incremental-memory-stick.md) stored the directory tree and Dropbox cursor in IndexedDB. Its 60-second freshness window lived in memory, so a page reload issued another delta request even after a recent check.

## Change

Persist the time of the last successful check with the account's index. Reopening within 60 seconds uses the stored view. The next demand after expiration continues the cursor, with concurrent callers in the page sharing the request. Empty delta responses also renew the window. An index from an earlier release gets one delta check to establish its timestamp.

Persist recently confirmed local writes alongside the cursor's tree so a reopened game can see its uploads inside the same window. Replay these changes over a separate view and discard that overlay after a successful delta. The saved tree stays consistent with Dropbox's cursor. A restarted upload queue can recover the cached revision before the first game mount. [Dropbox cursor documentation](https://docs.dropboxapi.com/dropbox-api/docs/detecting-changes)

## Verification

The focused regression reproduced an extra `get_metadata` before a pending write on a reopened page. It now covers the upload, a read at 59,999 ms, a coalesced check at 60,000 ms, and a later check that returns an empty delta with the same cursor.

Booted the local European WipEout Pulse ISO with WebGPU and Wasm in headless Chrome and WebKit. Each engine finished repeated scans of a synthetic Dropbox account with 96 save directories. The initial scan used one recursive listing and one pagination request. A reload within the window used zero metadata requests and saw the cached file. After advancing the test clock past the minute, another reload used one continuation and saw the external replacement. Each run also exercised two manual sync clicks. The scans downloaded zero file contents. Live Dropbox and its network latency were outside the browser runs.

The production build passed. The first automated run passed its unit tests and stopped when the restricted command sandbox refused a localhost bind. With localhost access, the full 1,709 unit tests, 14 server checks, and three Wasm PSP fixtures passed. The fixtures were `io/directory/directory`, `utility/savedata/idlist`, and `utility/savedata/listtimes`.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
