# Measure precompiling the next instruction of paused MediEvil threads

## Investigation

The compiler queues static JAL callees and emits the caller continuation at PC + 8 when it lies inside the decoded region. A JR reads its target register before the delay slot. One return can lead to different callers, and the callee can reload RA from its stack. BREAK and ERET leave the sequential path. Earlier trials measured [separate call and syscall continuations](2026-12-28-medievil-wasm-boundary-prefetch.md), [fixed branch targets and fallthrough exits](2026-12-28-medievil-wasm-block-exits.md), and [addresses inferred from RA at restore](2026-12-28-wasm-resume-entry-trial.md). [PPSSPP jump-register interpreter](https://github.com/hrydgard/ppsspp/blob/facf1f401c5fe1cf56c66463352c80ec1f2f7419/Core/MIPS/Interpreter.cpp#L361)

This trial used the thread's actual resume PC after a host wait or a guest wait threw a scheduling exception. It queued the PC once per replay if an applicable Wasm region was missing and the CPU could enter Wasm at that address. A second trial also included time-slice stops that resume the current thread. Neither trial calls a debugger or alters which address the guest resumes at.

## Verification

Restored slots 4 and 5 in fresh Chrome workers with 4× rendering, WebGPU, xBRZ textures and normal playback. Restored at boot vblank 150 and repeated the same movement and camera inputs. Recorded the interval from the first resumed vblank to vblank 120 and the largest inter-vblank gap. Each run presented 118 frames in that interval, used the dedicated compiler worker, and reported zero generated JavaScript regions, Wasm failures or open error dialogs.

| Scene and trial | Cold window | Longest cold interval | Runs |
| --- | ---: | ---: | ---: |
| Dan's Crypt, control | 2.252–2.275 s | 116–119 ms | 2 |
| Dan's Crypt, wait resume PCs | 2.251–2.253 s | 117–119 ms | 2 |
| Dan's Crypt, include time slices | 2.271 s | 122 ms | 1 |
| Dan's Crypt, disable JAL prefetch | 2.251–2.258 s | 117–119 ms | 2 |
| Graveyard, control | 2.259–2.275 s | 219–237 ms | 2 |
| Graveyard, wait resume PCs | 2.251–2.268 s | 222–231 ms | 2 |
| Graveyard, include time slices | 2.284 s | 236 ms | 1 |
| Graveyard, disable JAL prefetch | 2.266–2.270 s | 229–230 ms | 2 |

Wait-based prefetch found one distinct missing resume PC in each cold Crypt run and had its Wasm entry ready when the thread resumed. The control had to request it on demand. The Graveyard found no such PC. Including time slices added 29–32 missing PCs across the two scenes. Only one was installed when the guest first resumed at it. Changing the batch limit from 24 to 12 regions and the partial-batch timer from 4 ms to 1 ms increased requests from 194 to 326 in the Crypt in a single comparison. Its 117 ms peak remained inside the control range. These results leave the compiler policy unchanged.

The largest gap ended at the second resumed vblank in every cold playback. With the same workers and code already compiled, the control's largest gaps were 23–25 ms in the Crypt and 24–25 ms in the Graveyard.

## Isolate the CPU code cache

Alternated warm restores with restores that invalidated only the CPU instruction cache after state revalidation and before playback. The same renderer, compiler worker, savestate and input sequence ran throughout each scene. The invalidation emptied the Wasm entry table and forced guest code to compile again. Each result below includes two windows beginning at the first resumed vblank.

| Scene | Warm window | CPU code cold | Warm peak | CPU code cold peak |
| --- | ---: | ---: | ---: | ---: |
| Dan's Crypt | 2.079–2.082 s | 2.219–2.220 s | 23 ms | 95–100 ms |
| Graveyard | 1.986–1.987 s | 2.231–2.250 s | 20–22 ms | 217–218 ms |

Emptying the code cache brought back the second-vblank stall with a renderer that had already run the scene. The comparison measures the combined cost of running without compiled blocks, discovering and compiling them, and installing their entries. It does not isolate binary compilation time. The existing JAL worker regression passed in the full Wasm test run on the earlier VFPU division revision.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
