# Keep hot VFPU math and prefixed moves in compiled Wasm

## Investigation

The Attica combat replay in Chains of Olympus called the host implementation of `VASIN`, `VSQRT` and `VCMOVT` about 28,700 times each over 360 guest vblanks in a warmed and instrumented WebKit run. It also sent about 57,400 source prefix writes to the host. `VSQRT` and `VCMOVT` already had unprefixed native paths. The prefix sequences in this scene still used the host path.

## Change

Use the existing Allegrex arcsine coefficient table in the Wasm math helper. The helper applies the segment interpolation, fixed-point quantization, signed zero, endpoints and invalid inputs with the same result bits as the CPU implementation. Fold adjacent known VFPU prefixes into square root, arcsine and conditional moves. Unary math applies prefix lane zero to the last output lane. Conditional moves read the prefixed source and destination values before writing any output lanes. A sequence with inherited prefixes can still use the existing interpreter helpers.

## Verification

- The previous emitter called the host in the expanded trig regression. The new emitter matched the reference over signed zeros, infinities, NaNs, segment boundaries and every binary32 exponent in shared and headless Wasm. The new prefix regression compares every VFPU register and control register after an overlapping, masked conditional move in a return delay slot. The web build, 1488 unit cases and 14 local server tests passed. The unit results include all 164 focused Wasm cases.
- All seven selected PSP captures passed with both Wasm and the interpreter. They cover prefixes, prefix lanes, overlapping operands, specials, NaNs, exact vector results and branch hazards. The initial isolated build could not resolve the external `ws` package. The retry linked the repository dependencies into the temporary build directory and ran the fixtures successfully.
- In the same 4× Attica replay, the updated emitter eliminated the observed calls for the three operations and source prefix writes. The two warmed, instrumented runs delivered 32.6 FPS on the published control and 34.4 FPS on the new build while the full PSP integration suite was also running. Neither browser run generated JavaScript dynarec regions or reported Wasm failures. These samples confirm the change in host-call coverage. They do not establish idle-host throughput or sustained 60 FPS.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
