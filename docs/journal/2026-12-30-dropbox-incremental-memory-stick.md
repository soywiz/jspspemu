# Cache the Dropbox Memory Stick with a recursive cursor

## Change

Enumerate the root of the Dropbox app folder with `list_folder` and `recursive: true`. Build a case-insensitive directory tree and persist it together with its cursor in an IndexedDB record scoped to the connected account. On reopening the page, use `list_folder/continue` to update the saved tree. The game, slot picker and sync actions share the refreshed view for 60 seconds. A new demand after the minute advances the same cursor, with concurrent requests sharing the same refresh. An expired cursor triggers a new root listing. Processing deltas in order preserves empty folders and removes deleted subtrees. [Dropbox cursor documentation](https://docs.dropboxapi.com/dropbox-api/docs/detecting-changes) [Dropbox recursive listing semantics](https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/files/list-folder)

A file upload can use a fresh cached revision and let Dropbox reject stale revisions. Confirmed uploads, directory creations and deletions update the mounted view immediately without refreshing the cursor. These local confirmations stay separate from the tree paired with the cursor, so an upload and deletion that net to an empty delta cannot leave a phantom entry. Directory refreshes and remote writes use the same local queue. Explicit backup and restore, directory creation, and deletion safeguards still use their existing confirmation paths. The index stores metadata and leaves file content to the upload and download endpoints.

## Verification

Booted the local European WipEout Pulse ISO in headless Chromium and WebKit using the production bundle, an isolated account, and a synthetic Dropbox API. The mock exposed 96 save directories, a two-page root listing, and a nested external file replacement between page loads. Both engines traced the guest's complete directory passes. Each first launch issued one recursive listing and one continuation. Reopening the page issued one continuation and zero root listings. The new file appeared in the guest walk and the deleted file disappeared. Two explicit sync actions after each scan made no additional metadata requests. None of the four scans downloaded file contents.

The focused tests cover the worker-port scan, persistent cursor reuse, paginated moves, ordered deletion and replacement, an empty delta, cursor reset, local uploads and upload conflicts. A controlled clock verifies that local writes, repeated scans and sync checks cause zero delta requests before 60 seconds, and concurrent demands make one continuation at expiry. Observed a failure during development when the first upload implementation modified the tree paired with the cursor. Keeping confirmed uploads in a separate view corrected that failure. The build, 1,678 unit tests, 14 server checks, and three Wasm PSP cases for directory and savedata listing passed. The browser cases used a mock account. Live Dropbox and its network latency were outside the test.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
