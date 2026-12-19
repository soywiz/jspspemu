# Classify clamped vertices inside the GE guard band

## Problem

The Attica fight spends time in float24 transforms even for vertices clearly outside a single clip plane. Disabling triangle strip clipping in a local experiment increased throughput but could discard the PSP guard band and near-plane rules.

## Change

Extend the existing interior test to produce plane flags for unambiguous positive-w positions when depth clamping is enabled. Reserve space for reciprocal and viewport rounding. Keep the precise path for sprites, ambiguous comparisons and possible guard band failures. Track crossings of the near plane for software rasterization.

## Verification

- The new test counted a precise transform before the change and zero after it for unambiguous positions. It also checks the fallback and triangle indices.
- Build, 276 unit tests, server checks and seven PSP clipping and bounding tests passed.
- A separate instrumented browser build ran the previous clipper alongside the current one in slot 2. Over ten one-second samples about 6,300 mesh comparisons per second agreed on primitive type, indices and near-plane flags, with no mismatches.
- A single-clipper run reached about 41.5 presentations per second at 2x. Scene complexity varies and the double-check build is unsuitable for measuring this speed.

## Risks

The comparison covers one fight. Other cameras and projection matrices may bring more points near a precision boundary.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
