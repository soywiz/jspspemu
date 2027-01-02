# Detect JavaScript dynarec use in Wasm integration tests

## Change

An autotest can produce the expected guest output even if it runs on the JavaScript dynarec. For tests selected with `--wasm`, check the emulator's counters after the guest exits and fail on JavaScript compilations or a reported Wasm compilation failure. Short-running fixtures can interpret instructions while their Wasm regions are being generated. The assertion permits that normal execution path.

The smoke run used four fixtures covering scalar arithmetic, VFPU results, thread timing, and a WebGPU render target used as a paletted texture. The proposed CI step runs them with the Wasm backend on the first integration shard. GitHub rejected the workflow update because the available OAuth credential lacks workflow scope. The integration runner check can be published independently.

## Verification

The four fixtures passed together in Deno 2.9.9 on the local Mac. The sandboxed attempt passed the three CPU and scheduling fixtures and failed to acquire a WebGPU adapter. The same bundle passed the render-target fixture after Deno gained access to the adapter.

An isolated negative control routed the Wasm ALU test to the JavaScript dynarec while retaining the `--wasm` test invocation. The new assertion failed with 911 JavaScript compilations. The experimental bundle was kept outside the production workflow.

## Execution metadata

- Date: 2027-01-02
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
