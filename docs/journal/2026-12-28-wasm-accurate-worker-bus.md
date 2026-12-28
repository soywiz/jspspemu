# Keep Wasm active with precise VFPU and the PSP data cache

## Problem

In the split browser player, selecting accurate VFPU at launch gave the CPU and GE workers plain shared RAM. The Wasm block cache required a `WebAssembly.Memory`, so the CPU interpreted every instruction. Enabling accurate VFPU or the PSP data cache after starting in fast mode also stopped native block execution.

## Change

The explicit Wasm backend uses the existing bus-based compiler with a private register page when accurate settings require the PSP memory bus. The GE keeps using its view of guest RAM and only sees cached CPU stores after the emulated cache writes them back. When fast VFPU and coherent RAM are available, the CPU uses the direct shared-memory emitter. Changing modes invalidates the affected compiled regions and updates the nested compiler worker's memory import. New Wasm sessions start with shared Wasm memory whenever the browser supports it, so they can switch to direct access without replacing guest RAM.

## Verification

- The two worker regressions reproduced the failure on the previous build. All 100 focused CPU tests passed with the fix. They cover native execution with a separate GE view, asynchronous compiler output, mode transitions, cached writes, and zero compiled JavaScript regions.
- The web build passed. The targeted Wasm run passed 1,236 unit tests, 12 server tests, and eight PSP fixtures. The same eight fixtures also passed in the interpreter.
- In Chrome, the bundled cube demo ran at 4× while switching across four precision and cache combinations in the same session. Wasm blocks executed in every combination, the compiler worker stayed active, and no JavaScript regions compiled. The display showed 57–60 FPS with no errors or dialogs.
- A local headless benchmark used a precompiled 720,000-operation loop with plain shared RAM, accurate VFPU, and the PSP data cache. After the first sample in each process, the register-only loop took 12.0–18.4 ms before and 0.41–0.80 ms after. The cached load, increment, and store loop took 15.9–19.1 ms before and 3.9–5.0 ms after. Both builds produced the same register values and cached store results. These measurements cover execution of two synthetic loops on an otherwise interpreted configuration. Scene transitions and compilation latency still require separate gameplay measurements.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
