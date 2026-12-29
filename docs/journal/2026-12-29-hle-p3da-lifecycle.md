# Manage the P3DA mixer lifecycle

## Problem

The P3DA bridge could mix PCM, but initialization and shutdown were registered as unimplemented. Firmware exposes those two NIDs through both the user and driver libraries. [Existing mixer verification](2026-12-28-hle-p3da-stereo-mix.md) · [Firmware driver exports](https://pspdev.github.io/psplibdoc/modules/sc_sascore.prx_sceP3da_driver.html)

## Change

The two firmware libraries share an explicit mixer workspace. Initialization accepts one to four channels and blocks of 64 to 2,048 samples in steps of 32. The core takes its dimensions from each call and grows the workspace if needed. It stages the stereo output before writing back to guest memory, allowing an output buffer to overlap an input. Exit releases the workspace and the guest can initialize it again. The preexisting implicit mixing path remains available until an explicit exit.

PPSSPP leaves initialization and shutdown empty. Jpcsp documents the block limits and records the dimensions passed to both initialization and the core. The lifecycle errors and overlapping-buffer behavior are local choices. Physical PSP validation, spatial filtering, and the opaque core record are still unresolved. The audit records 468 pending pairs, of which 311 are explicitly unimplemented and 157 have partial behavior. [PPSSPP P3DA](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceP3da.cpp) · [Jpcsp P3DA](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceP3da.java)

## Verification

- The new guest lifecycle regression initially failed on the missing firmware driver import. It now covers workspace growth, dimension and pointer errors, stereo output and boundary canaries, overlapping buffers, shutdown, and reinitialization on dynarec, interpreter, and Wasm. The state round-trip checks that loading a snapshot restores an open mixer after the guest closed it.
- The production build, 1,401 unit tests, and 12 serving checks passed. The captured PSP cases `audio/sascore/pcm`, `audio/sascore/sascore`, and `audio/sascore/outputmode` passed on all three engines. Those cases exercise the shared audio path. A synthetic MIPS ELF opened in the normal headless loader verifies the P3DA imports and output directly on each backend.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
