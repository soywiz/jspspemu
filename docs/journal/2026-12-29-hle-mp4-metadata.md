# Count PSP movie metadata records

## Problem

The `sceMp4GetNumberOfMetaData` import at `sceMp4/0x113E9E7B` resolved to the explicit unimplemented handler. PPSSPP logs the call as unimplemented. Jpcsp has a movie handle argument and returns zero from its placeholder.

## Change

The MP4 parser counts the complete records in movie-level Sony USMT/MTDT boxes when the guest creates a movie through its file callbacks. The query reads the count for the selected movie. Truncated optional metadata leaves the movie tracks usable. The existing PSP-muxed fixtures have USMT boxes inside tracks that contain end-of-track markers. The movie count is zero for those files. A separate remux generated with a title confirmed four records in the movie-level box. This layout is documented by the [FFmpeg PSP muxer](https://github.com/FFmpeg/FFmpeg/blob/master/libavformat/movenc.c).

The ledger records partial local behavior. The exact PSP count for additional metadata formats and the firmware's invalid-handle and malformed-record behavior need hardware evidence. The pinned inventory has 458 pending pairs, of which 324 are explicitly unimplemented and 134 have partial behavior. All pinned candidates have a runtime registration.

## Verification

- The guest MP4 regression failed on JavaScript dynarec, interpreter, and Wasm before the change with the unresolved-import error. It passes on all three after the change. It covers distinct open movies, complete and truncated records, track markers, and discarded handles.
- The production build, 1,377 unit cases, and 12 serving checks passed. The captured PSP case `video/mp4/avchold` passed on all three CPU backends.
- The normal headless loader ran MIPS ELF probes with the actual FFmpeg remux and the original untagged MP4. Both probes verified movie creation through guest seek and read callbacks, the audio track count, metadata counts of four and zero, and deletion on all three CPU backends.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
