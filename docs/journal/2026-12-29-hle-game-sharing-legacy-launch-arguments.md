# Pass the host identity to legacy Game Sharing executables

## Problem and change

Twisted Metal: Head-On's shared executable checks for three startup arguments and parses the second as a MAC address. The normal receiver passed the executable path alone, so the game took its disc startup path. The sender now includes its virtual PSP station MAC with an approved 0x54-byte share. The receiver supplies the executable path, that MAC, and the short offer name. The transfer endpoint's address remains dedicated to discovery and transport. The optional packet leaves the original offer format usable by older clients.

The game accepts the offer name as its third string and passes the string to its startup debug formatter. The value used for that string by the physical PSP receiver remains unverified. The emulator keeps this launch's existing virtual working directory and USB/WLAN boot metadata. Both reference emulators accept a separate startup argument buffer for USB/WLAN execution. [PPSSPP USB/WLAN loader](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernel.cpp#L1098) · [Jpcsp USB/WLAN loader](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/LoadExecForKernel.java#L122)

## Verification

- The guest startup fixture first saw only the synthetic filename. It now reads all three arguments on JavaScript dynarec, interpreter, and Wasm and verifies the default argument string for regular files and newer shares. The real 0x54-byte HLE import fixture also verifies that the address carried through the transfer belongs to the emulated sender.
- Two Chromium Wasm players discovered the Twisted Metal share without a code, displayed progress, and transferred the same 6,065,584-byte PBP as the prior check. The normal receiver used the sender's MAC and `GameShar` offer name, rendered the game, and reported its network initialization error. Its full shared game remains unverified.
- The European WipEout Pure release sent its 8,375,792-byte teaser through the same browser flow. The receiver got the `ES00001` offer name and the sender's station MAC. Its language selection screen accepted input and the demo continued into the intro.
- The build, 1,500 unit tests, 14 local server tests, and five captured PSP utility, loader, and Ad Hoc cases passed on each of the three engines. The initial paired run failed when the sandbox denied listening on loopback. Repeating the same cases with the local relay permitted passed. After rebasing onto `96b1b2eb`, the build, 1,501 unit tests, 14 local server tests, and the five Wasm captures passed. The audit still lists 530 pending pairs across 102 libraries.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
