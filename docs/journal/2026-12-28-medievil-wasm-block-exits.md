# Measure Wasm block exit prefetch in MediEvil

## Investigation

Direct calls already queue the statically known callee. A linking call also identifies the caller continuation at PC + 8. The compiler emits that continuation when it lies inside the region. Earlier trials measured [separate call and syscall continuations](2026-12-28-medievil-wasm-boundary-prefetch.md) and [entry points inferred from saved return registers](2026-12-28-wasm-resume-entry-trial.md).

The target of JR RA depends on the register at execution. The guest can load it from the stack before the jump, and different callers can share the same return instruction. PPSSPP reads the jump register before executing the delay slot and masks the low two bits. Jpcsp also resolves the jump using the register value. BREAK and ERET leave the normal sequential path. A standalone syscall may resume at PC + 4, while a syscall in a JR delay slot resumes at the captured jump target. [PPSSPP interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L361), [Jpcsp branch state](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Allegrex/BcuState.java)

Tried adding two kinds of entries to the existing bounded idle compiler queue. One variant used fixed branch targets outside the compiled entries. A second used the next PC after a region ended with a sequential path. It skipped returns, calls, exceptions, and syscalls. A third enabled both. An initial sequential trial also queued bytes after JR and was excluded from the final comparison.

## Verification

Replayed Dan's Crypt (slot 4) and the Graveyard (slot 5) in fresh Chrome workers with WebGPU at 4× and xBRZ textures. Restored at boot vblank 150 and repeated the same movement and camera inputs. Timed from the first resumed vblank to vblank 120. Every run presented 118 frames during the measured interval, used the dedicated compiler worker, and reported zero generated JavaScript regions and Wasm failures.

| Scene and trial | Cold window | Longest vblank interval | Runs |
| --- | ---: | ---: | ---: |
| Dan's Crypt, control | 2.247–2.251 s | 115–116 ms | 2 |
| Dan's Crypt, fixed branch targets | 2.245–2.249 s | 115–119 ms | 2 |
| Dan's Crypt, sequential exits | 2.250–2.264 s | 118–119 ms | 2 |
| Dan's Crypt, both | 2.247–2.282 s | 116–124 ms | 2 |
| Graveyard, control | 2.261–2.262 s | 225 ms | 2 |
| Graveyard, both | 2.264–2.268 s | 224–226 ms | 2 |

Fixed targets added 426–485 candidate PCs in the Crypt. Sequential exits added 162–167, and the combined trial selected 186–193 in the Graveyard. These figures count distinct candidates, including candidates the CPU may have reached before the worker installed their code. Return speculation and the two exit variants have yet to reduce cold stalls consistently. The player retains its existing prefetch policy.

Two separate control launches per scene compared the cold replay with a second restore in the same workers. The framebuffer was 2048 × 1088 and fast-forward was off. The longest cold interval ended at the second resumed vblank in all four launches.

| Scene | Cold replay | Warm replay | Longest cold interval | Longest warm interval |
| --- | ---: | ---: | ---: | ---: |
| Dan's Crypt | 2.248–2.253 s | 2.079–2.089 s | 119–120 ms | 23–24 ms |
| Graveyard | 2.258–2.267 s | 1.985–1.986 s | 226–229 ms | 24–29 ms |

Over the full replay, cold region decoding occupied 29–33 ms across the two scenes. Synchronous GE mailbox waits totaled 281 ms in the Crypt and 166–167 ms in the Graveyard. The warm runs spent 257–259 ms and 157–163 ms in those waits, respectively.

Separate CPU-worker samples focused on the interval from the first to the third resumed vblank. The interpreter accounted for approximately 48 ms in the cold Crypt replay and 84 ms in the cold Graveyard replay. The Wasm table dispatcher accounted for approximately 52 ms and 75 ms, respectively. The sampling added overhead, so these runs were kept separate from the timing comparison. The samples attribute work to the CPU worker and do not measure how long individual modules waited for compilation or installation.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
