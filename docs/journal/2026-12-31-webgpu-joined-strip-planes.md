# Preserve GE texture planes for joined triangle strips

## Problem

The Vulkan runner returned `0x00ef0f` at pixel `(2, 2)` in the native-scale direct-color panel test. The expected green was `0x00ff00`. The earlier texel-space clamp fixed a separate high-resolution rounding error. It only operates where the renderer adds extra samples around an atlas tile, so it leaves native sampling untouched.

The panel fixture joins two strips with repeated vertex indices. The draw expands the strip to a triangle list and removes those connectors. Texture plane setup previously tried to calculate the reciprocal area of each connector and abandoned the whole batch when it encountered a zero-area triangle. The remaining triangles then used host interpolation, which could place a sample slightly below the texel center before the GE truncation. Evaluating the GE planes at the center of the failing pixel produced U=2.5 and V=2.5 in texels.

## Change

Skip repeated-index connectors during texture plane setup. The calculation still uses the original strip index to determine winding and emits one plane per triangle in the expanded draw. Empty strips and other unsupported plane configurations keep their existing fallback. The color regression now reports the scale and pixel coordinates on failure.

## Verification

- The web build, 1,785 unit tests and 14 local server tests passed. The focused Wasm integration run passed all 150 cases with Metal.
- The 16-wide and 28-wide direct-color tests passed in headless WebKit, Chromium Metal and Chromium SwiftShader.
- The candidate passed the build and all six integration shards on Linux. Shard 1 also passed the original native-scale panel regression. [GitHub Actions](https://github.com/soywiz/jspspemu/actions/runs/52949854492)
- The Puyo Pop Fever checkpoint at 2× with xBRZ presented 719 frames in 720 emulated VBlanks in headless macOS WebKit. It took 12.31 seconds, including a 292 ms pause immediately after the first frame. Neither JavaScript recompilation nor a Wasm failure was recorded. This one replay does not settle cold-start variance.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
