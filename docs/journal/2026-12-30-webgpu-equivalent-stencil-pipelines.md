# Reuse WebGPU pipelines for equivalent stencil states

## Problem

The general GE WGSL module uses runtime branches for PSP effects in WebKit. Immutable color, depth and stencil settings still select a host pipeline. The Attica trace included separate native pipelines for an unconditional masked stencil operation and for disabled stencil, even though neither could change a fragment or the stencil value.

## Change

In `pipelineState`, use the canonical read mask for constant comparisons. Keep a stencil write mask only when the PSP enables writable bits and the comparison can reach an operation that writes. For read-only stencil, retain the effective comparison. An always-pass state with no possible writes shares the descriptor used by disabled stencil. Writable states retain their existing operation mapping, including the 5551 handling.

## Isolated system WebKit measurements

Measured three observed Attica descriptors in separate no-window WKWebView workers on macOS 27.2.1. Cold requests used a new shader source with a small arithmetic variation and repeated the same module and descriptor in the same worker. These measurements cover readiness before the first draw.

| Shader and state | Module validation | First native pipeline | Repeat pipeline |
| --- | ---: | ---: | ---: |
| General GE, alpha blend with stencil | 22 ms | 1,002 ms | 2 ms |
| General GE, alpha blend | 20 ms | 966 ms | 2 ms |
| General GE, depth-tested mesh | 19 ms | 956 ms | 2 ms |
| General GE restricted to the existing sprite effects | 5–7 ms | 945–1,126 ms | 1–2 ms |
| Sprite effects with unreachable shader code removed in the scratch benchmark | 4–5 ms | 940–1,105 ms | 1 ms |
| Minimal vertex and fragment shaders with the same three fixed states | 0–2 ms | 10–55 ms | 0–1 ms |

The scratch sprite reduction took WGSL source from 49,440 to 29,341 bytes while retaining the PSP sprite routines. Its native compilation still took about one second. The trivial control isolates the cost of the same host state with a much smaller shader. Neither isolated shader experiment changes the production shader or measures gameplay.

## Verification

- The new regression reproduced the extra stencil state before the change. It now covers inactive writes, masked writes, an active pass write, a filtering comparison and an always-fail comparison. All 281 GPU unit tests passed.
- The web build passed. Six Wasm PSP fixtures passed, covering stencil writes, both depth precision cases, lines, rectangles and triangle strips.
- At 4× the same 600-vblank Attica route used 31 base pipelines with the change, down from 32 before it. Optional requests held at 13. In the paired headless WebKit runs, the control measured 49.72 and 50.39 FPS and the changed build measured 49.53 and 50.59 FPS. The first vblank gap was 355 ms in the control and 378 ms with the change. The route reported zero Wasm failures or JavaScript dynarec compilations. This test establishes one fewer pipeline request and leaves the cold gameplay delay unresolved.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
