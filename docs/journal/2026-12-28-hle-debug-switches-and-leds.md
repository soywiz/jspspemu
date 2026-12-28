# Connect the PSP debug switches and LEDs to the utility imports

## Change

`sceKernelGetGPI` reads the eight development-kit switches of the virtual console. `sceKernelSetGPO` updates the independent eight-bit debug LED output, available to an embedding debugger through the emulator context. Switches default to zero, matching the production console. The output keeps the existing return convention, also used by Jpcsp. [PPSSPP debug I/O](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernel.cpp) · [Jpcsp debugger integration](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/UtilsForUser.java)

## Verification

- Both guest dispatch tests previously read zero after the host set the switch bank. The JavaScript JIT and interpreter now read the low eight switch bits, drive and clear the LEDs, and keep the two banks independent.
- The build passed. Unit and server results were 1033/1033 and 12/12. The PSP captures `misc/testgp`, `misc/dcache`, and `misc/sdkver` passed in both engines. These cover neighboring utility imports. The debug I/O itself was exercised on the virtual device.
- After integrating the concurrent WebGPU upload change, the build passed again with 1034 unit tests, 12 server tests, and all four selected PSP captures in both engines. The combined run added `gpu/primitives/lines`.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
