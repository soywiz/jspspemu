# Report unavailable Matching2 worlds through the guest callback

## Problem

Patapon 3, Invizimals and Phantasy Star Portable 2 call `sceNpMatching2GetWorldInfoList` (NID `0xA53E7C69`). Both pinned references leave it unimplemented, which kept the call outside the original candidate inventory. Phantasy Star Portable 2 enters a waiting state after the request and needs its guest callback to resume.

## Change

Validate the context, server ID and options, then queue the request with its own ID and a bounded pool allocation. Publish PSP event 2 with `NP_MATCHING2_SERVER_NOT_AVAILABLE` (`0x80550C0E`) and a null result. An explicit abort replaces that error with `NP_MATCHING2_REQUEST_ABORTED`. Closing the context removes its queued requests. The existing server-info operation and saved callback identifiers share the same delivery path.

## Investigation

The public Sony directory for the European Phantasy Star Portable 2 title ID `NPWR01280` contains one agent advertisement. It contains no world records. The current infrastructure relay routes packets between its virtual LAN peers. It has no connection to a Matching2 agent. For this reason the callback reports the unavailable server and leaves world and room enumeration pending. The [PSP error list](https://docs.rs/pspsdk/latest/src/pspsdk/sys/error.rs.html#1505) identifies the error code. The Patapon 3 European executable checks event 2 in its original world response handler.

## Verification

- The guest TCP regression failed with a missing export on all three engines before the change. It passed on JavaScript JIT, the interpreter and Wasm afterward. It exercises validation, default options, deferred callback arguments and GP, pool reuse, abort, context teardown and save-state replay for both server and world requests.
- The European Phantasy Star Portable 2 ISO loaded through the normal emulator entry point on all three engines. The original guest routine at `0x08C2B4E8` called its own import and its callback at `0x08C2CAD4` moved the request state from 2 to 1 without setting a world ID. The retail probe supplied the downloaded public XML as the directory response. The two-console regression exercised the real guest DNS and TCP path independently.
- The production build, 1,574 unit tests and 14 web server tests passed. PSP captures passed on all three engines for `net/npauth/ticketparam`, `net/http/http`, `threads/callbacks/create` and `threads/callbacks/notify`.
- The pinned audit reports 550 pending library/NID pairs. The added pair records the retail world-list import and its partial behavior. Every listed import has a local handler or an explicit unimplemented registration.

World data from an authenticated Matching2 service, exact firmware timing and hardware error delivery remain unverified.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
