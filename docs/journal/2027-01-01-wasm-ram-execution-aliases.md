# Compile PSP RAM execution aliases in the Wasm backend

## Problem

Demand compilation stripped the upper address bits from the guest PC. The generated entry could then run at the physical address only. The interpreter continued to execute the uncached and kernel aliases even after compilation, including when cache tags were observed. PPSSPP maps primary RAM at `0x08000000`, `0x48000000`, `0x88000000` and `0xc8000000`. Jpcsp masks the address when looking up the common RAM backing. The PSP jump target still depends on the virtual PC. [PPSSPP memory map](https://github.com/hrydgard/ppsspp/blob/dda8206c45b2d0fa294a5d49acbed66cb4902346/Core/MemMap.cpp#L153-L158) · [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/dda8206c45b2d0fa294a5d49acbed66cb4902346/Core/MIPS/Interpreter.cpp) · [Jpcsp fast memory](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/memory/FastMemory.java)

## Change

Use the full address for Wasm region discovery, dispatch and jump targets. Compare physical ranges when invalidating code and keep a list of translated alias prefixes for individual line invalidations. Keep virtual addresses unsigned when restoring portable Wasm hints. The first implementation exposed a signed line-alignment calculation in the observed-fetch emitter. At a kernel alias it tried to enumerate the range from a negative line to a positive PC and aborted compilation. Treating the aligned line as unsigned fixed that case.

## Verification

- The regression failed before the change at the first uncached execution alias. It now executes `JAL`, its delay slot and the return target using the alias. It checks observed cache tags, saves and reloads portable Wasm hints, and checks that invalidating a physical line or an alias of a range retracts all compiled copies.
- In headless Chrome with the real compiler worker, the control executed only the physical entry natively. The updated build executed all four addresses in both shared-memory and memory-bus mode. A line invalidation through the kernel alias discarded all four copies. The runs generated zero JavaScript dynarec compilations and zero Wasm failures.
- All 194 focused Wasm unit tests, 1,828 full unit tests, 15 isolated server checks and the web build passed. PSP delay-slot branches, instruction cache, cache operations, load/store and LL/SC passed in both Wasm and the interpreter.
- Chrome probes recorded zero alias dispatches in the sampled Spider-Man 3 and Type-0 combat windows before the change. In the 300-vblank WipEout Pure mid-race replay at 4×, repeats measured 54.95–55.52 FPS on the control and 55.87–56.33 FPS with the change. First-restore peaks ranged from 99.8 to 101.1 ms in the control and from 99.6 to 101.0 ms in the candidate. Every replay presented 299 frames. The small comparison does not establish a performance gain. The WipEout race still runs below its full rate at these settings.

## Execution metadata

- Date: 2027-01-01 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
