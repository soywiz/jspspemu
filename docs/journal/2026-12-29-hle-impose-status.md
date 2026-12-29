# Share system status between the Impose driver and VSH

## Problem

Six firmware NIDs for `sceImposeSetStatus` resolved to the unimplemented catalog. PPSSPP's firmware survey identifies them as the same routine across firmware generations. Its pinned handler and Jpcsp's handler return success without recording a status. The PSP export catalogs identify the corresponding readers and VSH entry points. [Pinned PPSSPP implementation](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceImpose.cpp) · [Impose firmware exports](https://pspdev.github.io/psplibdoc/modules/impose.prx_sceImpose_driver.html) · [VSH firmware exports](https://pspdev.github.io/psplibdoc/modules/vshbridge.prx_sceVshBridge.html)

## Change

Eight driver setters, six driver getters and two VSH wrappers now access one status word owned by `sceImpose`. The driver reexports the existing Impose functions and adds the status imports under its own library name. The saved word is separate from the settings change mask. States from older builds begin at the emulator's default zero and use the new driver exports when restored. The 6.60 compatibility table identifies the getter paired with the latest setter. [6.60 NID compatibility table](https://github.com/TheOfficialFloW/Adrenaline/blob/master/cef/systemctrl/nid_table.h)

The canonical getter and setter remain partial because the physical PSP status values, startup state and mode-specific effects are unknown. The review ledger records the other imports as verified aliases of this shared implementation. The three unknown exports mapped to `B497314D` remain unresolved. The reference audit reports 464 pending pairs in 100 libraries, with 303 explicitly unimplemented, 161 partial and zero unregistered candidates.

## Verification

- The new guest regression first failed with the unresolved status import on dynarec, interpreter, and Wasm. It now writes every setter, reads every getter, checks both VSH directions, verifies the driver library scope and exercises the independent settings change mask.
- Snapshot tests verify both a state captured with the earlier alias arrangement and a current state carrying a nonzero status. A synthetic MIPS ELF opened in the normal headless loader imports both libraries and round-trips the state on all three engines.
- The production build, 1,408 unit tests and 12 serving checks passed. The captured PSP cases `utility/systemparam/systemparam`, `utility/dialog/status`, `ctrl/ctrl` and `modules/startoptions/startoptions` passed on each engine. The captured cases cover adjacent HLE behavior. The guest regression and ELF exercise the new status imports directly.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
