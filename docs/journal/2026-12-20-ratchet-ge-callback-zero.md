# Resume GE lists that signal callback slot zero

## Problem

Ratchet & Clank: Size Matters (Europe, Australia) stopped at a black screen. The user thread waited in `sceGeDrawSync` while the vblank thread continued. A second sample showed the same list (0x35000020) paused at the same address with no outstanding renderer work.

## Investigation and change

The extra FINISH/END pair initially looked suspicious. The preceding word was SIGNAL PAUSE with token 0xDEAD, followed by END and two FINISH/END pairs. The GE correctly paused at the first pair. The list requested callback zero and the only installed callback had ID one, so the handler could never resume it. A browser experiment changing just the initial callback number reached language selection.

PPSSPP `Core/HLE/sceGe.cpp` (cde820ca) allocates the lowest free slot in a 16-entry table. Jpcsp `sceGe_user.java` (00ac4d6d) also limits IDs to 0 through 15. Use those slots, return errors for exhaustion and invalid removals, and publish only successful changes to the worker. Preserve callback numbers in older snapshots when first modifying their tables. No game-specific checks or forced resumes.

## Verification

The previous implementation failed two tests, returning one and delivering zero interrupts for a submission targeting slot zero. The build, 447 unit tests, server check and 11 PSP GE tests passed after the change. A separate test checks old callback IDs across registration. A clean browser launch with standard workers reached language selection, the Spanish title and the five-slot save picker. Starting a new save, skipping the Pokitaru intro and acknowledging the Memory Stick notice allowed walking to the water. The player's five FPS readings during 4.1 seconds of movement were 26, 29, 29, 29 and 29. Classify as ingame. Later levels and extended play remain unverified.

## Screenshots

Cold launch with the same disc and default worker settings, before any input. The original build stayed black. The new build displayed the language picker within seven seconds.

![Before, Ratchet and Clank cold launch](./images/2026-12-20-ratchet-ge-callback-zero/before.png)

![After, Ratchet and Clank cold launch](./images/2026-12-20-ratchet-ge-callback-zero/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> ratchet and clank no bootea

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
