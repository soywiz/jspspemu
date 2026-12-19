# Puzzle Bobble Pocket and GE patches

## Problem

The Japanese release stalled on its initial loading screen. Once it started, the aiming arrow and the rotating menu marker were missing, and the rotating start prompt was cut off.

## Change and investigation

The probes separated boot progress from the missing draws. The patch cases exercised GE Bézier and spline tessellation and texture coordinate scaling. The Bézier change preserved normalized texture width in `aaf2044`. Spline tessellation followed in `23013a5`, with matrix changes split from already queued geometry in `b1e4bb7`.

Suspecting splines alone would have missed the Bézier path used by the visible elements. Comparing title, character, board, and round captures gave distinct checkpoints for the startup and drawing failures.

## Verification

The recorded Bézier unit run passed 106 of 106 tests. The browser test log recorded 21 passes and six failures, so that run did not establish a clean full browser suite. The retained game captures include the title screen, selection screens, and a round.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
