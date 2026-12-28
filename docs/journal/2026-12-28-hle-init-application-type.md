# Report the PSP boot application type from the recorded launch

## Change

`sceKernelApplicationType` (`0x7233B5BC`) now classifies the recorded launch API with the 6.60 Init mapping. Updater, app, and POPS launches retain their distinct key configurations. The firmware's game API values report PSP game, and the remaining firmware modes report VSH. Frontend boot paths use the existing derived API type. A runtime with no launch information retains the PSP game default. The query reports boot metadata. Starting a resident VSH, updater, or POPS firmware environment remains separate work. [uOFW Init classification](https://github.com/uofw/uofw/blob/master/src/kd/init/init.c) · [PSPSDK API types and key configurations](https://pspdev.github.io/pspsdk/pspinit_8h.html) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceKernel.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/InitForKernel.java)

## Verification

- The targeted suite first passed 16/26. The guest import returned the old constant for VSH, updater, app, and POPS launch cases. With the new lookup, all 26 tests passed. The JIT and interpreter fixtures cover firmware API values through the actual import, a frontend launch at a guest `flash0:` path, the existing PBP and UMD boot paths, and executable replacement via SystemCtrl. The SystemCtrl cases start the pinned `simple.prx`, check metadata during startup and after cleanup, and verify its `Hello world!` output. They use plain PSP code under the requested launch metadata.
- Build passed with 1,104 unit tests and 12 web server checks. `modules/loadexec/loader`, `modules/startoptions/startoptions`, `sysmem/freesize`, `power/power`, `umd/io/umd_io`, and `umd/callbacks/umd` passed on JIT, interpreter, and Wasm.
- All 808 JIT integration tests passed on Deno 2.9.9 with macOS WebGPU. The six shards passed 241/241, 114/114, 114/114, 113/113, 113/113, and 113/113.
- The pinned audit reports 419 reviewed pending rows, including 390 unregistered, 10 local placeholders, and 19 registered partial implementations. `InitForKernel/0x7233B5BC` is no longer partial. Physical hardware captures across each firmware launch mode were unavailable.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
