# Deliver Matching2 room request failures to the guest

## Problem

The retail Phantasy Star Portable 2 and Patapon 3 executables import the Matching2 search, create-and-join, join and leave operations. Their middleware records an assigned request ID and expects a deferred callback. PPSSPP `29f0a23` has placeholders or incomplete handlers for these operations. Jpcsp `00ac4d6` marks all four unimplemented. [PPSSPP Matching2 handlers](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp2.cpp#L448) · [Jpcsp Matching2 handlers](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceNpMatching2.java#L435)

## Change

The four imports validate the local context, the request record and the callback options. Join and leave also validate the 64-bit room ID. The retail create-and-join and join callers supply six arguments and receive the request ID through the sixth argument. Search and leave supply four arguments. The operations share the existing pool allocation, asynchronous callback, abort and session teardown paths.

The public title directory advertises agent endpoints. The emulator currently has no connection to a room agent. Each accepted room request completes with `NP_MATCHING2_SERVER_NOT_AVAILABLE`, a null payload and its own event code. The success paths that need an agent remain partial. [PSP Matching2 errors](https://docs.rs/pspsdk/latest/src/pspsdk/sys/error.rs.html#1505-1539) · [Matching2 event constants](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp2.h#L184)

## Verification

- The guest TCP regression failed first on the unresolved search export and again on the missing join export. It passed on JavaScript JIT, the interpreter and Wasm after the registrations and handlers were added. It checks all four callback events and their request IDs, pool reuse, invalid inputs, context-default options, abort, context stop and save-state replay.
- Booted the European Phantasy Star Portable 2 disc image on the three backends. The test supplied a public-directory-shaped fixture and a selected world. The original guest search routine invoked its own import. The three other operations were invoked through the imported stubs with their original game callbacks. Each callback delivered `0x80550C0E` and returned the game object to its idle request state with no room ID.
- The production build, all 1,586 unit tests, and all 14 local server tests passed. The PSP captures for NP Auth ticket parameters, HTTP, callback creation, and callback notification passed on each of the three CPU backends.
- The pinned audit reports 549 pending pairs, 254 explicit placeholders, 295 partial implementations, and zero unregistered candidates. The total increased by one because the game uses the join import that both references leave inert.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
