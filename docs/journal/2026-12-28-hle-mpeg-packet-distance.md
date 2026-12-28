# Report the distance between MPEG packet queues

## Changes

- Implemented `sceMpeg/C2F02CDD` with the signed sector distance between the first pending video and audio PES packets. It returns the no-data error when either queue is empty and validates the guest output before writing.
- The MPEG tracks retain packet payload positions until an access unit consumes them. Those positions are separate from physical ring reuse, which can occur while an incomplete unit is in copied host memory. Absolute stream offsets preserve the relative order when the producer wraps its ring address. Track flush and restart discard old positions.

## Verification

- Both guest modes initially failed at the missing query. They now exercise the normal ringbuffer put import and a real guest callback, empty and invalid queries, matching sectors, both signs across wrap, and audio consumption. Repeated queries leave the pending positions available.
- The build, 945 unit tests, and 12 local server tests passed. `video/mpeg/ringbuffer/avail`, `video/mpeg/avcdetail`, and `video/psmfplayer/start` passed on the JIT and interpreter. Those captures use the regular player APIs. The guest regression covers the exact private import. The result for a partially consumed packet and the first call from an older snapshot without packet position records remain unverified on hardware.
- After incorporating the concurrent matrix and vector Wasm changes, the build, 946 unit tests, and 12 local server tests passed. The combined tree passed `video/mpeg/ringbuffer/avail` and `video/mpeg/avcdetail` on the JIT and interpreter, and `cpu/vfpu/matrix` and `cpu/vfpu/gum` on Wasm.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
