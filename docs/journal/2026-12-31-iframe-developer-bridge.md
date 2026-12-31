# Enable developer commands in embedded JSPspEmu

## Change

The iframe's main thread now accepts version-independent request messages addressed to the `jspspemu` channel. It verifies the direct parent window and its exact origin, then dispatches existing developer commands and returns the request ID with the result. Snapshots transfer as ArrayBuffers and captures return PNG Blobs. Same-origin parents are enabled by default. Hosted builds can add exact origins with `JSPSPEMU_EMBED_ORIGINS`.

The launcher now provides the cross-origin resource policy required when an isolated page embeds it. WebKit failed to attach the frame before the header was present. Other player assets retain their existing resource policy.

## Verification

All 1,803 unit tests and 15 server checks passed. The bridge tests covered permitted and unrelated windows, incorrect and opaque origins, inherited method names, argument validation, asynchronous errors and snapshot transfer.

Headless Chromium listed and opened an installed copy of the silent Cube sample via the iframe. Headless WebKit returned the installed game list and opened the sample by URL. Both returned GPU profiles and PNGs, restored a snapshot from the parent and accepted controller input. The untrusted parent origin received no response in either browser.

The headless WebKit iframe refused to persist a File or Blob in IndexedDB during installation. Its streaming path worked. The bridge leaves the browser's storage policy and the player's installed library storage format in place.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
