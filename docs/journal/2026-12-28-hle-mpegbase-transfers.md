# MPEG packet and AVC plane transfers

## Change

- Implemented `sceMpegBasePESpacketCopy` (0xBEA18F91) as a scatter-gather copy from the PSP's main processor into Media Engine or guest RAM. It follows the descriptor links and validates the whole list before writing, including size, address and cycle checks.
- Implemented `sceMpegBaseYCrCbCopy` (0x7AC0321A). The import reads decoded AVC planes from Media Engine or guest memory and copies the pairs selected by the guest flags, using the separate sizes of the left and right macroblock columns.

## Verification

- Both guest engines originally failed at the missing PES import. They now pass a guest regression that links nonadjacent descriptors, transfers bytes through Media Engine RAM, copies both AVC fields, and checks left/right plane sizes, surrounding memory and rejection of a cyclic list.
- Build, 859 Node tests, and 12 local server tests passed. Four PSP MPEG color conversion and decoding fixtures passed on the JIT and two passed on the interpreter. The new transfer lists use synthetic guest data. The pinned audit reports 631 unresolved candidates.
- After integrating the concurrent GE palette correction, the build, 860 Node tests, 12 server tests, and four focused PSP palette and AVC fixtures passed.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
