# Inline coherent RAM words in the JavaScript dynarec

## Problem

The Attica battle spent roughly 930 ms per second in the main guest thread. Linking return addresses and dispatching compiled functions directly measured 67–70% of real time against a 67–69% reference. Those experiments stayed outside the player.

## Change

Emit a range check and a typed array access for LW, SW, LWC1 and SWC1. Preserve all 32 bits of floating point data. The runtime upper bound is zero under Accurate. VRAM, peripheral registers and aliases still go through the ordinary memory methods. The same compiled function can switch modes.

## Investigation and verification

An initial extra view into main RAM passed the unit suite but broke the existing browser slot. The serializer names buffers by the first path that reaches them. Reusing the original word array removed the new path and restored the old slot successfully.

- The regression counted four method calls before the change and zero for coherent RAM afterward. It exercises both ends of RAM, a negative displacement, an instruction in a delay slot, a NaN payload, a mode change, VRAM, an uncached alias and MMIO.
- Build, 260 unit tests, server isolation and ten targeted PSP cases in both the dynarec and interpreter passed.
- In the same 2× fight, seconds 5–12 and 12–20 of guest time ran at 74.3% and 75.9% of real time (17.4 and 17.6 FPS). Cold compilation still costs time. Future changes to the memory layout must keep generated word indexing in sync.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
