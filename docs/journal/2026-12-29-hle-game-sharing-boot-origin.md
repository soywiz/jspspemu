# Report the Game Sharing boot source to the guest

## Problem and change

The Game Sharing receiver opened its payload through the regular file launcher. Its kernel imports identified the boot as Memory Stick (`0x141`) and returned a synthetic filename, even though firmware starts shared executables from a buffer using the USB/WLAN launch type (`0x130`). The receiver now carries the launch source through both player controllers, including a backend restart. The guest sees USB/WLAN as the launch API and boot device, and a null init filename. The optional gameplay room is handed to the network manager separately from the launch type. [PSPSDK boot type](https://pspdev.github.io/pspsdk/pspinit_8h.html) · [Firmware buffer launch](https://github.com/uofw/uofw/blob/master/src/kd/loadexec/loadexec.c#L809) · [Jpcsp init constants](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/InitForKernel.java#L31)

## Verification

- The new MIPS import regression first observed `0x141` on all three CPU backends. It now verifies the API type, both boot-device exports, game application type, and init filename for shared games with and without a gameplay room. A regular local file load of the same PBP verifies the Memory Stick boot metadata.
- The production build, all 1,485 unit tests, and 14 local server tests passed. The captured `modules/loadexec/loader`, `utility/dialog/sizes`, `utility/dialog/status`, and paired `net/adhoc/pair/basic` cases passed on JavaScript dynarec, interpreter, and Wasm.
- The European Bomberman release again transferred its 7,937,696-byte PBP without an invitation code between Chromium players on Wasm. The sender and receiver displayed progress. The receiver worker exposed `0x130`, the shared copy reached its title screen, and both players started the standard battle. Movement entered on the receiving player appeared on both screens.
- The exact Twisted Metal: Head-On share still exited after trying to open `disc0:/PSP_GAME/USRDIR/` when booted through the updated shared launcher on Wasm. Its title-specific startup path remains open. The pinned reference audit still reproduces all 528 pending pairs across 102 libraries.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
