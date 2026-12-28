# Video decoder work memory

## Changes

- Implemented the video codec open, version, EDRAM allocation, and EDRAM release exports. Both codec types report their work-area size through the guest descriptor. EDRAM uses the shared Media Engine allocator, and each codec context retains its own allocation.
- Releasing a descriptor clears its guest address fields and releases its recorded block. Duplicate requests, invalid descriptor ranges, and sizes outside the allocator's capacity report an error.
- The four import delays follow the measurements noted in PPSSPP's timing fixture. The remaining decoder operations are outside this batch.

## Verification

- Before the change, both guest backends failed at the missing open import. Afterward both executed all four imports through MIPS stubs. The test checks the version, alignment, allocation reuse, independence of two contexts, and a request that would wrap its size field.
- Passed the build, all 904 unit cases, all 12 server cases, and `video/mpeg/avcdetail`, `video/mpeg/cscvme`, `me/vram/vram`, and `me/audiofifo/audiofifo` on both JIT and interpreter.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
