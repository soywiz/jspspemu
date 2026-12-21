# Finish Memory Stick writes locally and publish Dropbox saves in the background

## Problem

The Memory Stick committed the bytes locally but waited for the remote blocks and index before letting the game proceed. The worker copied every save back to the page. Even a slot listing waited for the active upload. In an isolated Chrome profile, withholding a simulated Dropbox block upload kept Lights Sample on the saving message with the load action disabled beyond 2.4 seconds.

## Change

Version 3 of the existing IndexedDB database adds a pendingSaves store. A save, rename or removal and the corresponding account-scoped markers commit together. One marker per case-folded path coalesces repeated writes. A generation check prevents both a stale file read and an old acknowledgement clearing a newer save. The worker sends a wake-up to the page. Only the local database contains the queued bytes.

The page waits 250 ms to group nearby changes, streams the files one at a time and publishes one revision-checked index. The last committed index stays readable, and pending writes and deletions shadow remote records. Network failures retry with backoff and the page checks for pending jobs after reconnect, reload and login. A newer remote timestamp or revision conflict stops automatic replacement. The backup and restore controls wait for the active upload.

The Memory Stick already uses IndexedDB transactions across files. The [OPFS API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) supports in-place file access and holds installed games here. Moving save data there would still leave the synchronization delay and would separate the file write from the [IndexedDB transaction](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Basic_Terminology#transaction) that records its pending upload.

## Verification

The build, 559 unit tests, 11 web tests and 33 PSP I/O and savedata cases passed. The new tests cover overwrites and deletes during a blocked transfer, failure and retry, account separation, worker notifications, game exclusion and newer remote records. Chromium exercised populated v1 and v2 databases, including concurrent readers, a blocked migration, fresh connections and stale acknowledgements.

In disposable Chrome profiles F2 made the Lights slot loadable in 111 ms with the worker and 114 ms with workers off. F3 reloaded the local slot while the first block upload was still deliberately stalled. These are individual observations including up to 50 ms of polling. A simulated HTTP 503 left a usable save after F3. Reloading under a different account sent no data. Restoring the original session retried the block and the index and emptied the queue.

## Limits

Network requests were intercepted in test profiles. No real Dropbox account was accessed. Closing the page suspends transfers until a page with the same linked account is available. Session tokens remain in session storage. Sessions predating account IDs use a temporary identifier and may need a manual backup after signing in again. Concurrent edits and device clock skew can require manual conflict resolution.

## Prompts

> se tarda bastante en guardar con dropbox, igual deberíamos guardar en local storage y luego en segundo plano subirlo a dropbox?

> bueno en indexeddb o lo que sea que usemos para la memorystick

> si usamos opfs igual mejor no?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
