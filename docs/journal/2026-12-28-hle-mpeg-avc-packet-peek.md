# Copy pending AVC PES packets through the MPEG import

## Changes

- `sceMpeg/B27711A8` now reads a queued AVC PES payload by index and exposes the running recovery-table snapshot when the guest stream supplies one. It bounds writes to the declared output record and applies the PSMF 0012 flag adjustment. The AVC reader can look ahead while leaving the existing access unit available to playback. MPEG save states created before packet payloads were recorded can read a pending packet from its still-resident ring sector. [Jpcsp packet query](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceMpeg.java)

## Verification

- Both guest modes first failed at the missing import. After the test's byte comparison was adapted to the local runner, the regressions covered an empty queue, lookahead across sectors, the legacy flag, the following normal AVC access unit, and exact bounds for the recovery-table copy.
- After rebasing onto `c8d64169`, the build, 1020 unit tests, and 12 local server tests passed. `video/mpeg/basic`, `video/mpeg/avcdetail`, `video/pmf_simple/pmf_simple`, and `video/psmfplayer/getvideodata` passed in both engines. The guest fixture exercises the direct packet query. Hardware timing and the original firmware's internal recovery-table population remain outside this coverage.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
