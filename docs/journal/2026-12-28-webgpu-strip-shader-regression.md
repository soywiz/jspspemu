# Restore the WebGPU strip visibility regression

## Problem

The interpreted run passed 806 of 807 integration cases. The strip visibility case concatenated the `geShader` generator with a compute entry point. The module therefore started with a JavaScript `function` declaration, which the WGSL parser rejected before the index assertions ran.

## Change

Generate the WGSL without the optional fragment primitive-index feature before appending the compute test entry point. The compute entry point calls the shared strip vertex selector directly.

## Verification

On the current checkout, the isolated Deno WebGPU case failed with the same parser error before the change. It passed afterward, exercising the expected indices for winding, flat shading, strip connectors, and clipped triangles.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
