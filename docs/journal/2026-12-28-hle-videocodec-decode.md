# Decode low-level PSP AVC streams

## Changes

- Implemented `sceVideocodec` NIDs `17099F0A`, `DBA273FA`, `A2F0564E`, and `307E6E1C`. Each guest context owns its decoder state and rotating Media Engine picture buffers. Type 0 submits timed AVC access units, publishes tiled YCbCr and picture records, and drains delayed pictures once. Type 1 writes decoded planar Y, Cr, and Cb into two alternating output slots. Delete releases the decoder and its allocations.
- Reused the MPEG picture release logic and tile encoder. OpenH264 timestamps associate delayed frames with their input metadata. The previous high-level MPEG snapshot type name is preserved.
- Reviewed the remaining four unregistered `sceVideocodec` exports. PPSSPP and Jpcsp leave frame crop, header scan, the memory control call, and mode changes as placeholders. The pinned inventory has 494 unregistered candidates, with 297 awaiting review.

## Verification

- A guest import fixture using the first access units from the pinned `video/mpeg/test.pmf` initially failed at the missing Decode NID. An intermediate build also hid existing imports because the bundler renamed the class after static callbacks were added. Explicit module registration restored the firmware library name.
- The JIT and interpreter fixtures now check zero-length rejection, Media Engine and guest RAM input, the picture marker and SEI records, one-time drain, allocation release, and byte-for-byte agreement between tiled and planar output for all three planes.
- Build, 909 unit tests, and 12 local server tests passed. Nine PSP captures passed on each backend: `avcdetail`, `cscavc`, `cscvme`, `decoderepeat`, `decodeend`, `deletetiming`, `video/mp4/avchold`, `me/vram/vram`, and `me/audiofifo/audiofifo`.
- After incorporating the concurrent linked Wasm transform change, the build, 910 unit tests, and 12 local server tests passed. Four video and Media Engine captures passed again on each backend. The Wasm matrix and conversion captures passed.
- Type 1 Stop clears the stream without publishing a planar frame, as in the pinned PPSSPP path. For type 0, paired interlaced field metadata and timing on physical hardware remain unverified. Type 0 publication aligns the buffers to macroblocks while reporting the visible dimensions.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
