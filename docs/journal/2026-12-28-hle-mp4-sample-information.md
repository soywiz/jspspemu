# PSP MP4 sample information and sync lookup

## Change

- The MP4 HLE now initializes an access unit, reports sample size, file position, duration, and timestamps, and searches the parsed sync-sample table in both directions. An AVC access unit can also return the corresponding sample record.
- MP4 sample information uses DTS then PTS. The access unit itself continues to store PTS then DTS. Jpcsp's AVC access-unit routine provides the field order, and the fixture separates the two clocks with reordered picture samples.

## Verification

- Both guest regressions first failed on the missing MP4 import. They now pass through the JIT and interpreter. MIPS read and seek callbacks open a real MP4 fixture, and the tests check its sample offsets, timestamps, sync lookup, access-unit bytes, and adjacent guest memory.
- Build, 844 Node tests, and 12 local server tests passed. The PSP AVC and JPEG fixtures passed on the JIT, and the AVC fixture passed on the interpreter. The pinned audit reports 658 unresolved candidates, down three from the AAC streaming checkpoint. The two references still use placeholders for the MP4 metadata count and timestamp-to-sample lookup.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
