# Bound wrapped sprite draws by their vertices

## Problem

The scissor on a 64-pixel RGB565 target included column and row 64. Wrapping the extra column into the next row marked 66 rows as drawn. Fetching commands at offset 0x2098 in the adjacent list then forced a full download.

## Change

Compute host bounds for each six-index through sprite using the same sixteenth-pixel truncation and zero bias as the vertex shader. Intersect each portion with its own horizontal pitch offset and vertical row advance. Preserve the previous conservative scissor for invalid coordinates, unsupported positions, immediate vertices and skinning. The ordinary single-sprite path retains its one-pixel vertical padding.

## Verification and risks

- The regression reported 130 host rows instead of 128 at 2×. It now verifies an exact pitch boundary, a crossing sprite in the same batch, and invalid index fallback. Build, 285 unit tests, server checks and five WebGPU PSP tests passed.
- The Fort Baxter trace showed 64 rows on both targets and the command fetch at offset 0x2098 stopped causing readbacks. Radar and text stayed visible during the ride. Partial replacement of the first rows by command data still triggered a download when restoring the target.
- Changes to the through-mode pixel bias or vertex expansion must keep these bounds conservative.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
