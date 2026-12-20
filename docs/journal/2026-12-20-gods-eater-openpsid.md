# Gods Eater Burst stops on entry to the main menu

## Diagnosis

On the European disc the opening movie played and the title accepted Start. The screen then went black, and the guest printed an assertion at src/app_mod/append.c line 39. In the main thread the return address 0x088576a8 led to a nonzero result check immediately after a call via 0x08a0f6f0. That stub was the unresolved sceOpenPSIDGetOpenPSID import. The preceding WLAN address call had succeeded. This ruled out a stall in the opening video for this particular failure. No MPEG timing changes were needed.

## Change

Registered the firmware 1.50 user export 0xC69BEBCE in the existing sceOpenPSID module. It returns zero and writes a synthetic 16-byte console identifier to valid guest memory. [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/Core/HLE/sceOpenPSID.cpp#L25-L44) uses the local MAC in the first six bytes. Our ad hoc MAC can change at boot and during relay negotiation. Chose the stable [Jpcsp test identifier](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceOpenPSID.java#L39-L47) across sessions. It is shared by emulator instances and contains no host hardware data.

## Verification

- Both new tests failed to resolve the NID before the change. They now exercise the syscall through the module manager, check the return register, verify stable output and sentinel bytes across fresh module instances, and cover null and truncated buffers.
- The build, 464 unit tests, two browser/server checks and 21 PSP I/O, UMD and Ethernet tests passed.
- From a fresh boot, entered New Game, typed both names, accepted the character model and saved. The opening story scene animated. Start skipped to the lobby, where directional input moved the character. WebGPU presented 149 frames over 5.100 seconds at 4×, with 306 vblanks and 5.105 seconds of guest time.
- Rebooted the disc with the same isolated Memory Stick. The selection changed from New Game to Continue Single Player. Loaded the 426,080-byte save and returned to the Entrance with the same code name.

## Remaining coverage

The game displayed a warning about the optional data pack and character unlock on both save and load. Acknowledging it let the base game proceed. The demo also logged a missing Node_Shadow. Neither blocked the lobby. Loading screens briefly dropped to single digits. Missions, optional content and networking are unverified.

## Screenshots

Cold boots of the same disc at 4×. Press Start at the title. Before, the assertion left the display black at zero FPS. After, the menu accepted input. The title animation timing differed between runs.

![Before, Gods Eater Burst after pressing Start at the title](./images/2026-12-20-gods-eater-openpsid/before.png)

![After, Gods Eater Burst after pressing Start at the title](./images/2026-12-20-gods-eater-openpsid/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
