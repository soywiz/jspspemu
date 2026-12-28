# Load VSH executables and query tool mode through SystemCtrl

## Changes

- Registered `2D10FB28` in both SystemCtrl libraries, and `ABA7F1B0` and `AF22D576` in the kernel library. They use the existing VSH executable loader, its guest argument checks, and its runtime replacement lifecycle. This matches the pinned PPSSPP forwarding of the API type call to its normal executable loader.
- Implemented the KDebug development-tool query from DIP switch 30, as in uOFW, and exposed the SystemCtrl tool classification derived from the same emulated switches. The currently modeled PSP hardware uses retail switch settings.

## Verification

- Both guest modes initially failed at the missing SystemCtrl and KDebug imports. The guest regression now covers missing paths and invalid arguments, checks both SystemCtrl libraries, and replaces the emulator runtime with the pinned `simple.prx`, observing its arguments and output from the new runtime.
- The build, 956 unit tests, and 12 local server tests passed. `modules/loadexec/loader`, `modules/startoptions/startoptions`, and `modules/unresolved/unresolved` passed on the JIT and interpreter. Those captures use the regular PSP APIs. The SystemCtrl fixture verifies the exact custom firmware imports. Custom firmware shell restart and booting a disc image through these imports remain outside the exercised PSP executable path.
- After incorporating the concurrent WebGPU uniform changes, the build, 956 unit tests, and 12 local server tests passed. `modules/loadexec/loader` passed on both engines. The JIT passed `gpu/exact/lighting` and `gpu/lighting/specular`, and the interpreter passed `gpu/lighting/shademap`.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
