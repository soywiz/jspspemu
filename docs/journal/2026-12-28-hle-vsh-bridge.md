# Expose the PSP VSH bridge entry points

## Changes

- Implemented `C9626587`, `C6395C03`, and `9929DDA5` in `sceVshBridge`. They use the existing buffer loader, positive controller read, and guest exit routines for a loaded PRX, sampled input, and ending the current emulated program.
- Both pinned references provide these adapters. The PSP firmware catalog identifies their library. The VSH exit follows the emulator's existing program exit path. Booting the physical PSP shell is outside the behavior exercised here. [Firmware exports](https://pspdev.github.io/psplibdoc/modules/vshbridge.prx_sceVshBridge.html)

## Verification

- The guest test initially failed at the missing buffer-load import. A first implementation check set controller data before sampling, which the input aggregator resets. The test now supplies input through a registered contributor. Each backend loads and unloads a pinned PRX, receives the sampled button and timestamp, and observes its own guest exit.
- The build, 924 unit tests, and 12 local server tests passed. `modules/startoptions/startoptions`, `modules/loadexec/loader`, `ctrl/sampling/sampling`, and `ctrl/sampling2/sampling2` passed on the JIT and interpreter.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
