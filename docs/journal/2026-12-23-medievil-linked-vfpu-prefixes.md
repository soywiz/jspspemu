# Guard inherited VFPU prefixes at compiled block boundaries

## Problem

The first VHDP after a branch in the crypt often follows three loads. The compiler correctly allowed for an inherited prefix, but always paid for a JS call even with the default prefix state. A 35-frame stationary sample recorded 530,011 quad dots with all three prefixes disabled.

## Change

Record whether any S, T or D prefix is enabled on dispatch and refresh that scratch word after VFPU imports. Explicit prefix writers use the same path even in a delay slot. A block can now test the flag once at its first eligible operation. Keep the existing behavior for a statically known writer or consumer. The flag is transient, rebuilt from the CPU state, and never stored in a save.

PPSSPP's Comp_VHdp rejects unknown prefixes, and Jpcsp's VfpuState loads both operands before storing. Assuming all incoming edges were unprefixed would ignore a mask installed in the preceding branch delay slot. Guarding at runtime keeps that case on the same prefix-aware path.

## Checks

- A sequence of linked blocks with a masked add, an optional mask on entry and a move in a return delay slot made nine helper calls before the change. It now makes four, all required by enabled masks. The test checks individual lanes and the return address.
- Compared 256 generated blocks for eight register and prefix seeds in each of three groups covering dots, arithmetic and mixed operations with conditional branches. JS and Wasm matched PC, vector registers, controls and source latch across 6,144 executions. A 30,000-iteration loop with 16 linked branch and VFPU groups fell from a median 18.15 to 3.19 ms in seven runs per variant.
- Build passed. Each of the default, interpreter and Wasm runs passed 635 unit checks, 12 web checks and 33 VFPU PSP autotests.
- Chrome with both workers, 4× and xBRZ. Moving from slot 4 for 6.5 seconds gave 258 presentations cold and 272 warm (38.5 FPS in 7.066 seconds), compared with 264 warm (37.2 FPS) on d5829043. Unprefixed quad dots fell out of the 16 most frequent helper calls in a separate 41-frame sample.

## Remaining risk

Any new compiled instruction that can leave a prefix active must update this flag. The CPU profile still reported 43.8% waiting. The game remains in slow.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
