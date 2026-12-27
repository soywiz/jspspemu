# Clip only referenced vertices in sparse GE draws

## Problem and change

In the first Final Fantasy Type-0 fight, Chrome profiled indexed line draws with roughly 86 indices across an average 339 KB of vertex data. The clipper checked positions across the entire range. For sparse indexed draws, visit each referenced position once and reuse its clipping flags across primitives. Keep the existing dense traversal for sprite endpoint pairs and near-plane tracking. Line visibility still depends on the flags of its own endpoints. [PPSSPP line clipping](https://github.com/hrydgard/ppsspp/blob/master/GPU/Software/Clipper.cpp)

## Verification

The regression checks two surviving lines and one discarded line, including shared vertices and indices near the end of a 4,096-vertex span. Position reads dropped from 12,288 to 12 in the test. The build, 712 unit tests, 12 local server checks, three PSP clipping fixtures and the PSP lines fixture passed.

In isolated Chrome at 4× with WebGPU and JavaScript dynarec, restored the same plaza save twice per build and replayed movement and attacks for 420 guest vblanks. The old build took 9.56 and 9.86 seconds. The new build took 7.42 and 7.29 seconds, reaching 94–96% guest speed. The HUD, target marker and attack effects rendered during the replay. Later fights remain unverified. Disc 1 remains in `5. slow`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
