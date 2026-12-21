# Resolve variable imports between PSP modules

## Problem

The European Gods Eater Burst disc could load the existing profile and enter the lobby after the [OpenPSID fix](./2026-12-20-gods-eater-openpsid.md). Following Tsubaki's instructions to visit the laboratory, returning to the desk, accepting Devil's Tail and leaving through the upper elevator exposed a separate failure. The loading animation stopped at zero FPS.

## Investigation

Other loading screens briefly dropped to single digits and recovered. This time EnemyManagerCreator remained inside the assertion at g000_enemy_manager.cpp line 69. The call site at 0x08bfaf48 contained a LUI and a load with both immediates zero. The field module's sixth import word pointed to a reference list for variable 0x80bdcae4 of obj__enemy__enemy_manager_o. Main exported that variable at 0x08a8f314. The loader skipped the table entirely. Function import warnings alone did not identify this dependency.

## Change

- Read both forms of the variable count in export headers, keep data symbols separate from functions, and read the relocation list and NID pairs from variable stubs. Check the table, every list word and each patch address against the importing allocation before registration.
- Apply MIPS32 and paired HI16/LO16 references from original addends, including signed low immediates and multiple high instructions. Update on registration and unload in either order. Preserve guest edits, invalidate changed code and refresh the retained main loader's target cache after a rewind.
- Compared [PPSSPP's variable relocations](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceKernelModule.cpp#L850-L942) and [Jpcsp's VStub reader](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/Loader.java#L1375-L1415). This path uses no title or address checks.

## Verification

- Both new tests failed before the change. The final build, 506 unit tests, two server checks and 46 PSP module, MPEG and PSMF cases passed. Tests include mixed exports, a variable-only provider, signed carry boundaries, unload, guest edits, state switching, unterminated lists and an out-of-range reference.
- Replayed the existing slot 2 from the desk. All 564 references in the 54 nonempty lists linked. The two instructions became 0x3c0208a9 and 0x8c51f314. The pointer at the resulting address was 0x09dca490 and the mission loaded.
- Chrome with both workers at 4× presented 151 frames in 5.030 seconds running through the City of Mercy. Fighting the Ogretail produced 154 presentations and 308 vblanks in 5.138 seconds with 281 full audio callbacks over six seconds. Rebooted, restored slot 4 during the encounter, attacked again and observed 156 presentations in 5.221 seconds and 234 full audio callbacks over five seconds. Damage, the map and the mission status menu updated.

## Limits

The local classification covers the existing single-player profile through combat on the first mission. Later missions, mission rewards, multiplayer and optional content remain untested. The loader handles the three observed relocation types. A snapshot of a secondary module made before this change may lack its variable tables. Re-entering from a state taken before the affected module loaded worked here.

## Screenshots

Same 4× disc and slot 2. Accept departure and skip the cutscene with Start. Before, the loading screen remained frozen at the assertion. After, the game entered the field with Lindow. The timing differs because the earlier build could never reach this camera.

![Before, Gods Eater Burst entering the first mission](./images/2026-12-21-prx-variable-imports/before.png)

![After, Gods Eater Burst entering the first mission](./images/2026-12-21-prx-variable-imports/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
