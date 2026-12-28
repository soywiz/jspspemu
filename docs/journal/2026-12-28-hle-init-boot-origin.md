# Preserve the PSP boot API type and startup filename

## Change

The user, VSH, USB/WLAN buffer, and SystemCtrl LoadExec routes carry their API type into the replacement runtime. The two boot-medium queries use the firmware's mappings. The storage-aware query resolves on the three documented firmware NIDs and can report the backing medium for disc emulation. Frontend launches derive their API type from the emulated boot device. [uOFW LoadExec](https://github.com/uofw/uofw/blob/master/src/kd/loadexec/loadexec.c) · [uOFW InitForKernel](https://github.com/uofw/uofw/blob/master/src/kd/modulemgr/init.c) · [PPSSPP firmware aliases](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/HLETables.cpp)

`sceKernelInitApitype` returns that recorded type. `sceKernelInitFileName` returns a kernel pointer during the startup thread's lifetime and clears it when startup returns. Buffer launches have an empty filename. The filename cleanup uses a registered save-state callback and retains the existing startup-thread cleanup. [uOFW init cleanup](https://github.com/uofw/uofw/blob/master/src/kd/init/init.c)

## Verification

- The guest regressions first failed at the missing `sceKernelInitFileName` import. The JIT and interpreter fixtures now exercise six replacement routes, all three aliases, the startup filename lifetime, and the difference between the normal and storage-aware boot-device results. The disc and Memory Stick frontend fixtures also verify the derived API types.
- The initial type check caught existing callers that provide two arguments to the host LoadExec hook. Keeping the API type optional at that boundary let those callers retain their existing behavior. Build, 1087 unit tests, and 12 server tests passed.
- All six JIT integration shards passed before integration with the new GE depth optimization on `main`, for a total of 808 tests.
- `modules/loadexec/loader`, `modules/startoptions/startoptions`, `sysmem/freesize`, `power/power`, and `threads/threads/suspend` passed on the interpreter and Wasm. Chromium with WebGPU booted the bundled cube ISO, paused its animation during suspension, and resumed in its three execution modes.
- The combined revision passed build, 1089 unit tests, 12 server tests, the same interpreter and Wasm fixtures and browser checks, and four targeted JIT fixtures for LoadExec, module start options, and depth rendering.
- The pinned audit now reports 420 reviewed pending pairs. Hardware captures for the PSP Go boot-device results remain pending. The application-type query still reports the PSP game key configuration for supported titles.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
