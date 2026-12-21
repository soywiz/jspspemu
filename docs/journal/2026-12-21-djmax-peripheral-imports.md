# Resolve the peripheral imports in DJ Max Portable 2

## Problem

The Korean release (ULKS46116) imported five unresolved functions at boot. It already registered a profile and reached the song selector. The warnings showed missing HLE coverage and did not establish a gameplay crash.

## Change

Store the UMD popup mode per sceImpose instance and expose both getter and setter. Read and peek of the disconnected headset remote clear all four latch words in a valid aligned buffer. Netconf update and shutdown now report the existing wrong-dialog error while there is no active network dialog. No network connection is simulated.

Compared PPSSPP ee224a78aaec4f103eb1fc0cc41f6273b3336f10 and Jpcsp 00ac4d6daedd89c0492093ae83fb0d3d819af414 in sceImpose, sceHprm and sceUtility. Both keep the UMD popup preference. Jpcsp clears the remote latch on read and leaves it unchanged on peek. Followed PPSSPP for both accesses so stale input cannot appear as a button press.

## Verification

The NID regression failed before implementation. Build, 530 unit tests, four server checks and the five PSP fixtures for dialog status, sizes, priority, UMD API and registration passed. Both rebuilt launches resolved all five imports.

Chrome used WebGPU at 4× and both default workers. Created an English profile and restored the earlier 4B song selection from slot 1. Loaded Ladymade Star and saved slot 2. A first pass with a screenshot during measurement showed two partial callbacks per active channel and 564 presentations over 9.65 seconds. A second attempt missed notes and returned to the title, so that interval mixes song and menu audio.

After restoring slot 2 and pressing all four lane keys together, the game showed a combo of nine. Measured 431 presentations in 7.183 seconds with 337 complete callbacks on each active audio channel. Reloading without probes restored the same state and reached a seven-note combo at 60 FPS. The local image moved to ingame. Sustained audio timing through a full song and multiplayer remain unverified.

## HLE inventory after this change

The [earlier audit](./2026-12-21-hle-coverage-audit.md) now counts 920 direct exports and 931 resolved pairs of 2,322 catalog entries, leaving 1,391 absent. Of these, 161 appeared in the sampled import warnings. Manual review now identifies at least 48 limited exports, including two new inactive-dialog handlers, two new disconnected-device reads and six pre-existing dialog initializers that validate requests without opening the utility.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> Cuantas APIs HLE faltan por implementar o estan parcialmente implementadas o se sabe que contienen errores?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
