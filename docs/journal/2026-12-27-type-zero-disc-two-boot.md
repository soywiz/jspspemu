# Verify the second disc of Final Fantasy Type-0

## Verification

The original Japanese v1.01 disc 2 booted from the local disc image and reached its own title screen with Chrome, WebGPU at 4× and the JavaScript dynarec. It loaded the system data created on disc 1. The title menu identifies itself as Disc 2 and offers Load Game and Mission List. Both opened the PSP savedata browser and correctly reported that the isolated Memory Stick had no campaign save.

Moved the image from `@untested` to the existing `@SHOWS LOAD INSTEAD OF NEW GAME` category. Starting a mission from this disc requires campaign progress. The test did not reach missions on this disc or perform a disc swap. The adjacent `FF0-Spanish-1.1` directory contains translation update files for an already patched disc image.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
