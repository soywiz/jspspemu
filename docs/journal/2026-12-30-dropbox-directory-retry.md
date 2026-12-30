# Reuse the Dropbox Memory Stick index after a failed refresh

## Problem

The recursive index already uses one root listing and then continues from the persisted cursor when a new mount needs to refresh it. The 60-second window was measured from the last successful response. A failed delta could therefore trigger another request on the next mount, including after a page reload. The connection warning also made the cloud mount hide the directory tree it already had.

## Change

Record a failed refresh of an existing index alongside the account's cached tree and cursor in IndexedDB. Defer another listing attempt for 60 seconds. Keep the last successful timestamp available for write conflict checks. Directory reads can still use the cached tree while the connection warning is active. The next eligible check resumes from the saved cursor. With no existing tree, the initial listing still uses the normal retry path. [Dropbox cursor documentation](https://docs.dropboxapi.com/dropbox-api/docs/detecting-changes)

## Verification

The regression reproduced an early retry on the previous build. It now confirms that remounts reuse the existing index, including after reloading the page, and that recovery fetches one delta when the minute expires. The existing concurrent mount tests continue to pass.

WipEout Pulse completed repeated walks through 96 mock Dropbox save folders in headless Chromium and WebKit. Each initial boot used one recursive listing and one pagination request. A fresh reopen used zero requests. The expired mount encountered one simulated HTTP 503 and still saw the cached entries. Another reopen within the minute used zero listing requests, including after two manual sync actions. After the minute elapsed, one cursor request published the external replacement. The scans downloaded zero file contents. Live Dropbox and its network latency were outside these runs.

The production build, 1,718 unit tests, 14 server checks, and three Wasm PSP fixtures passed. The fixtures covered directory enumeration and savedata list IDs and timestamps.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
