# Throttle retries of the initial Dropbox directory listing

## Problem

The Memory Stick mount loads a recursive root index and persists it with its Dropbox cursor. Later mounts reuse the index for 60 seconds and then request changes from that cursor. When the first root request failed, the retry timestamp had no index to attach to. Reopening the game or reloading the player could repeat the same request immediately.

## Change

Persist the last listing failure per account even before the first successful tree exists. Read that timestamp on reopen and wait 60 seconds before attempting another listing. A successful refresh stores the tree and cursor and clears the failure timestamp. The IndexedDB write for a failure without a tree preserves any complete index published by another tab. The first successful listing and any paginated results still establish the cursor for future checks. [Dropbox cursor documentation](https://docs.dropboxapi.com/dropbox-api/docs/detecting-changes#folder-cursors)

## Verification

The regression failed on the previous build. A remount at 59,999 ms made another root request and read the newly returned directory. With the fix, remounting and reopening both reuse the cooldown. The first eligible mount at 60,000 ms retries once and stores the recovered index.

Headless Chromium and WebKit ran WipEout Pulse against a simulated Dropbox account with 96 save directories. An initial HTTP 503 produced one root request. A page reopen and manual sync inside the window produced zero listing requests. The recovered root listing took two pages. A fresh reopen took zero requests. On an existing index, the expired mount issued one cursor request, the next reopen during an outage reused the cache, and the next eligible mount issued one cursor request and showed the expected external replacement. The open game made no additional listings when the clock advanced past the window. The tests used simulated responses and a controlled clock for expiry.

The production build, 1,733 unit tests, 14 server checks, and three Wasm fixtures passed. The fixtures covered directory enumeration and savedata list IDs and timestamps.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
