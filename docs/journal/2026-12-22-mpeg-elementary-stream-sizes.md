# Complete the MPEG elementary stream size queries

## Problem

The guest movie player imported sceMpegQueryPcmEsSize without an HLE export. Our name database also labeled two NIDs as sceMpegQueryUserdataEsSize. [The PSP test imports](../../data/pspautotests-disabled/tests/video/mpeg/mpeg-imports.S) and both reference emulators distinguish the size query at 0xC45C99CC from sceMpegGetUserdataAu at 0x01977054.

## Change and reference check

Implemented the PCM and userdata queries, corrected the label and routed the existing ATRAC query through the same validation. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceMpeg.cpp#L45-L54) and [Jpcsp](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceMpeg.java#L108-L115) agree on the sizes. PCM uses 320 bytes for both buffers, userdata uses 0xA0000 for both, and ATRAC uses 2112 and 8192. The old ATRAC code could modify the first output before throwing on the second.

## Verification and limits

The import regression failed before implementation. It invokes all three NIDs, checks both guest words and adjacent sentinels, and checks invalid handles, null and misaligned output addresses. The build, 591 unit tests, 11 server checks and 15 MPEG and PMF fixtures passed. The ATRAC fixture confirms the sizes on a normal call. We require aligned, writable pairs for all three queries. Jpcsp annotates the ATRAC outputs as nullable and PPSSPP checks alignment less strictly for userdata, so malformed calls still need hardware verification. PCM and userdata demux are separate operations.

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
