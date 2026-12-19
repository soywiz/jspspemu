# Link fast CPU blocks in the shared player worker

## Problem

After reducing queue waits, Attica spent roughly 919 ms/s running the main guest thread. Short regions repeatedly returned from the JavaScript dynarec to the CPU dispatcher. The stand-alone Wasm loop backend does not link these calls, returns and control-flow edges.

## Change

Fast JavaScript worker launches use a fixed, shared WebAssembly memory where available. Compile batches of decoded basic blocks asynchronously, dispatch via an indirect table and return to existing JavaScript code on unsupported instructions. Check the full PC and remaining budget before each block. Follow the dynarec's scalar arithmetic settings and keep delay slots paired with branches. Disabled fast settings, data cache emulation, pending hazards or an unsupported host leave execution in JavaScript. Loading and invalidating code remove affected links, including pending asynchronous compilations.

Keep the register scratch area outside the guest views in the last page. Save only the original guest buffer length. The CPU and GE receive the same allocation. Both plain and page-aligned shared buffers retain strict size checks.

## Investigation

A smaller hashed table repeatedly displaced hot entries. One instrumented sample reported approximately 19,000 fallbacks per second at 0x089ab9c4 alone. Direct indexing within a 4 MiB code window with full PC tags cut JavaScript transitions. This costs a 4 MiB tag array plus one million table slots per active worker cache. The table is allocated on first compilation, so cloning a guest thread does not allocate another table.

## Verification

The new state and block tests failed before implementation. Checked save compatibility in both directions, including GE visibility, a branch loop and its cycle budget, aliased RAM, likely slots, PC collisions, mode switches, stale asynchronous code and warm restoration. The build passed. Ran 27 selected PSP CPU cases in normal and interpreted mode and nine with the experimental Wasm backend. All passed, as did the final 274 unit tests. The worker tests exercise the new path directly. The ordinary PSP integration suite uses other memory layouts.

The same 2× Attica fight from slot 2 reached 38.2 flips/s over ten seconds starting four seconds after restore, compared with 24.2 with JavaScript alone in an earlier run. A second load in the same worker remained playable. A separate eight-second video with movement and attacks had 306 monotonically advancing presentations, no missing surfaces and no RAM fallback. This remains short of 60 FPS. Precise exceptional arithmetic, other titles and long-running memory pressure remain regression risks.

A temporary experiment bypassing triangle-strip checks and bus cache lookup reached 45.6 flips/s. Blindly skipping these checks risks geometry errors and stale reads. Neither bypass is part of this change.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
