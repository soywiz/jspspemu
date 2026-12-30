# Compare Attica batch preparation and Wasm register reuse

## Investigation

Used the Attica combat checkpoint in headless WebKit with Wasm, native-size textures and post-processing disabled. The samples replay the same movement and attacks. Variants were applied to scratch bundles outside the production code.

- At 4×, reusing the last framebuffer target descriptor reached 50.49 and 51.98 FPS in repeated runs. Using `queue.writeBuffer` for geometry in place of mapped uploads reached 51.15 and 51.20 FPS. The surrounding controls reached 50.75 and 51.48 FPS. Both candidates stayed within the variation of the controls.
- At 1×, reusing a Wasm local for operations that update the same integer register in adjacent instructions reached 48.20 and 52.06 FPS. Keeping up to two guest registers in locals over a longer instruction sequence reached 49.69 and 52.08 FPS. The surrounding controls reached 50.83 and 53.56 FPS. The scratch emitters generated larger blocks in some cases, and the replay showed no repeatable throughput gain.
- In a separate warm 1× trace, Wasm block execution accounted for about 4 seconds over 360 vblanks across the instrumented calls. About 5,800 transfers used instruction helpers, and zero accesses used the generic host memory-bus load or store imports. The absolute timing includes instrumentation. This trace gives little reason to target the generic memory-bus imports in this scene.

## Verification

All changes in this investigation remained in scratch bundles. The benchmark differences leave these optimizations unproven for Attica and leave sustained 60 FPS open.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
