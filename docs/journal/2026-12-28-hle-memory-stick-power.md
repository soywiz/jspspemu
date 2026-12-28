# Implement Syscon Memory Stick power control

## Changes

- Implemented the Memory Stick power query and control under `sceSyscon_driver`, with the twenty firmware imports listed in the PSP catalog. The query returns the signed byte most recently set by the control, matching the uOFW Syscon state and ABI.
- Connected that state to the mounted Memory Stick filesystems. When power is off, new file and directory operations and capacity queries see an unavailable device. Card insertion remains a separate physical setting. The existing raw device presence inquiry still reports the physical card state.

## Verification

- Both guest modes initially failed at the missing power query. They now pass all twenty imports, verify that a powered-off card still reports insertion, check device errors for a directory open and capacity query, and confirm that access resumes after power is restored. Removing an inserted card leaves the recorded power state intact.
- The build, 943 unit tests, and 12 local server tests passed. `io/msstor/msstor`, `utility/savedata/nomemstick`, and `utility/savedata/initstatus` passed on the JIT and interpreter. Guest tests toggle power directly. Hardware switching latency and the effect on already-open file handles remain unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
