# Latch the virtual PSP wired remote's key transitions

## Problem

The virtual headphone remote exposed held keys through `sceHprmPeekCurrentKey`. The latch imports always returned four zero words, including when a guest had received a real virtual key event. PPSSPP 29f0a23 and Jpcsp 00ac4d6 also use empty latch responses. PSPSDK describes the read and peek operations and identifies the remote key bits. The Rust bindings confirm that the result has four words. [PSPSDK HPRM exports](https://pspdev.github.io/pspsdk/psphprm_8h.html) · [Rust HPRM declarations](https://docs.rs/pspsdk/latest/src/pspsdk/sys/hprm.rs.html) · [PPSSPP HPRM implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceHprm.cpp#L56) · [Jpcsp HPRM implementation](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceHprm.java#L84)

## Change

Remote input and rail power changes latch the edges of the supported key bits. Both firmware libraries read the same pending record, and a successful read consumes it. Powering off or detaching the remote records releases for held keys. Pending transitions survive save and restore. A disconnected console with no pending events still returns an empty latch.

The virtual device uses the controller latch's order of make, break, press and release for the four words. It samples when the effective keys change. The exact layout, polling cadence and physical remote timing remain open. The audit now explicitly tracks 11 latch entries as partial, for 526 pending pairs in 102 libraries with 290 explicit unimplemented markers and 236 partial handlers.

## Verification

- The three new guest regressions fail on the original code because a powered key press still reads as four zeros. All nine HPRM tests pass on the revised code. They verify masked keys, power and detach edges, alias sharing, non-consuming peek, consuming read, invalid pointers, output bounds and pending events across save states.
- A standalone MIPS ELF imported both HPRM libraries and Syscon through the normal Node emulator loader. It verified the complete power, press, peek, read and release sequence on dynarec, interpreter and Wasm.
- The production build, 1,455 unit tests and 14 serving checks passed. The captured `ctrl/ctrl`, `ctrl/sampling/sampling`, `power/power` and `power/volatile/trylock` cases passed on interpreter and Wasm.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
