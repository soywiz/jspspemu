# Apply Media Engine clock commands

## Problem

The pinned Jpcsp audit lists the Media Engine power commands under its Java class name. PSP firmware exports them through `sceMePower_driver` and `sceMeWrapper_driver`. The current Media Engine also runs secondary code at a fixed instruction rate, so a guest divider change has no effect. [uOFW Media Engine wrapper](https://github.com/uofw/uofw/blob/master/src/kd/me_wrapper/me_wrapper.c) · [PSP firmware export catalog](https://pspdev.github.io/psplibdoc/modules/me_wrapper.prx_sceMePower_driver.html)

## Change

The firmware power exports and the corresponding direct Media Engine commands accept CPU and bus gears and toggle the AW eDRAM bus clock gate. The secondary CPU observes its own clock registers. CPU execution follows the encoded divider and the shared PLL, and a zero numerator pauses secondary execution until the clock resumes. Both sysreg gate imports update the same clock bit and return its previous state. [Register map](https://www.psdevwiki.com/psp/Hardware_Registers) · [Media Engine clock command reference](https://github.com/fabegalo/psp-native/blob/699ecf76e0a7135b78630afb089a663c5a615522/src/psp_media.cpp#L142)

The three firmware driver implementations remain partial. Hardware minimum clock rates, the timing of the RPCs, and bus and DDR refresh timing need further evidence. The reference-only namespace retains its unresolved registrations, including the three requests now covered under their actual firmware names. The inventory includes 467 pending pairs, with 313 explicitly unimplemented and 154 partial.

## Verification

- The new guest regression first failed on the missing firmware driver export on dynarec, interpreter, and Wasm. It now runs real secondary Allegrex code to read both divider registers, counts iterations at full and half speed, verifies pause and resume, and checks that a guest PLL change also affects the Media Engine. The sysreg and RPC gate APIs observe the same bit and leave neighboring bits intact.
- On the rebased checkpoint, the production build, 1,397 unit cases, and 12 serving checks passed. The five captured PSP cases `me/audiofifo/audiofifo`, `me/vram/vram`, `power/cpu`, `power/freq`, and `gpu/primitives/lines` passed on all three engines. A MIPS ELF opened in the normal headless loader also verified both firmware import libraries, secondary register readback, and pause and resume on each backend.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
