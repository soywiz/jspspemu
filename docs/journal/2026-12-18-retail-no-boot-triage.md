# Triage the no-boot PSP titles

## Context

The requested pass covered Tales of Eternia, Bomberman Land, OutRun, WipEout Pulse, LocoRoco 2, MediEvil, The Sims 2, Metal Gear Solid: Peace Walker, and the wider no-boot folder.

## Changes and investigation

- Tales of Eternia played music with no visible scene. The through-mode GE depth range fix is in `b2e189a`.
- Bomberman Land exposed a missing zlib syscall (`72da435`). A later case with saved data also needed named `umd0` paths interpreted as absolute-sector device reads instead of ordinary byte files (`ec6160a`).
- The OutRun boot traces led to using the declared size of PSP import records (`f06b7da`). WipEout Pulse retried module loads after skipping an uncompressed relocation segment. The ELF loader now handles that segment (`502c1d6`).
- LocoRoco 2 and MediEvil were reproduced separately around transitions and disc state. The UMD changes preserve the power-current drive state and report the start sector of a file (`30fec46`, `e78af85`). The user confirmed that LocoRoco 2 appeared to work after retesting.
- The Sims 2 investigation exercised file-backed AVC decoding to PSP YCbCr buffers (`6cf82af`). Peace Walker exposed missing module loading from file descriptors and linking between guest modules (`a8f81e8`, `d984c6a`).
- The wider corpus exposed additional UMD file offsets and read-ahead hints (`804db96`, `0303e9d`). The retained logs include Patapon, Sonic Rivals 2, Metal Slug Anthology, Prince of Persia, Valkyrie Profile, and several other titles. A loader or title checkpoint was recorded as such rather than counted as a complete playthrough.

## Verification

The archived targeted runs passed six of six UMD checks, seven of seven MPEG and color conversion checks, and seven of seven module checks. The user reported that WipEout Pulse and Bomberman started after their fixes. The results are per-title checkpoints, with the remaining unverified transitions carried forward.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
