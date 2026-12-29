# Configure Media Engine picture memory

## Problem

The `sceVideocodecSetMemory` NID `0x745A7B7A` had an unimplemented registration and raw AVC decoding allocated individual picture buffers on demand. The PSP passes the configured dimensions in the decoder context and places four picture slots in Media Engine RAM. [PSP-native reference implementation](https://github.com/fabegalo/psp-native/blob/699ecf76e0a7135b78630afb089a663c5a615522/src/psp_media.cpp#L267)

## Change

The type-zero, mode-two call reserves four tiled-picture slots for the requested dimensions. It keeps a valid reservation if validation or replacement fails. Decoding publishes each frame's actual dimensions and tile layout within the configured slot size. An oversized decoded picture fails before publishing its descriptors. The decoder releases the reservation on deletion. Callers that have yet to configure memory still use the existing on-demand buffers. Snapshots from before the change can identify an initialized decoder from its guest instance pointer.

The real `sceMeVideo_driver` export at `0x6D68B223` implements picture-memory setup and decoder version queries. The pinned references disagree on the name of the library, and `sceMeVideo` retains its unresolved declaration. Both video implementations are recorded as partial. Physical PSP slot addresses, additional memory modes, timing, and error mapping remain open. The inventory includes 459 pending entries, with 321 explicitly unimplemented and 138 partial. The additional entry is the reviewed driver implementation under its firmware library name.

## Verification

- The new guest regression initially returned the unresolved-import error on all three CPU backends. It now checks the public and driver calls, rejects invalid geometry and out-of-memory configurations, decodes a 144 × 80 picture in a 480 × 272 allocation, and verifies that the allocator can reclaim the entire four-slot block. A 160 × 96 configuration also fit the fixture picture. The rejection case uses 128 × 64 and exercises the oversized picture while draining. The standalone interpreter regression now initializes its private test header to avoid depending on RAM left by another test.
- Six captured PSP cases passed on JavaScript dynarec, interpreter, and Wasm, covering AVC detail, drain, repeated decoding, color conversion, MP4 frame order, and a WebGPU draw. The normal headless loader also decoded the fixture's first access unit through a MIPS ELF that imports both video libraries. After rebasing onto `0a08fa31`, the build, 1,386 unit cases, 12 serving checks, and all three headless probes passed. The six captured cases and two FPU cases passed on Wasm on that base.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
