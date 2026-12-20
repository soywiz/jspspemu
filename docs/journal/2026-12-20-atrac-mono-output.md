# Honor ATRAC mono output setup and PCM bounds

## Problem

The European Silent Hill Shattered Memories executable imports `sceAtracSetMOutHalfwayBuffer` (0x5CF9D852). The loader reported the missing import. Mapping it to ordinary stereo setup would write two samples into each single-channel slot. The opening videos and first questionnaire could run before this change, so the import alone does not establish a sound failure in that sequence.

## Implementation and references

- Implemented all four MOut full and halfway buffer entry points in `src/hle/module/sceAtrac3plus.ts`, sharing size, codec, streaming and timing checks with ordinary setup. Updated the two missing NID labels and the NOT_MONO error code.
- Stored the requested output mode on the decoder ID so older states default to stereo. Use the PCM stride for initial skipped samples, preroll, direct decoding, seeks and trimmed output on ATRAC3 and ATRAC3plus. Source and output channel counts remain independent.
- PPSSPP cde820ca `Core/HLE/sceAtrac.cpp` and `AtracCtx.cpp` distinguish rejecting stereo before ID allocation from configuring an existing ID and returning 0x80630019. Jpcsp 00ac4d6d `sceAtrac3plus.java` confirms the mono flag for the halfway APIs. Its full-buffer stubs do not exercise PCM writes.

## Checks and limitations

- The new `test/hle/atracTest.ts` regression first failed on the missing function. The c0mono file looked suitable from its name, but declares two RIFF channels. Used the one-channel `test_mono.at3` fixture for direct sample comparisons against normal playback. Verified a trimmed and a full frame, a canary after the PCM, malformed sizes, channel queries, ID reuse and an ATRAC3plus stereo input on the existing-ID path.
- Build, 399 unit tests, server test, 20 PSP ATRAC tests and six persistent media tests passed.
- A native one-channel ATRAC3plus file was unavailable in the fixtures. The existing-ID behavior on invalid input follows PPSSPP. Audible output later in the game still needs checking.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
