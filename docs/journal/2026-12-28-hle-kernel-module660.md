# Register the PSP 6.60 kernel module loader exports

## Changes

- Registered `22BDBEFF` and `CE0A74A5` in `ModuleMgrForKernel`. The firmware export table places the module information query and VSH disc module loader there. The shared loader and query accept kernel option and output pointers when called from a kernel thread. Kernel imports also retain the existing module manager exports and provider instance. [uOFW modulemgr exports](https://github.com/uofw/uofw/blob/master/src/kd/modulemgr/exports.exp)
- The disc load import follows the existing PSP module loading lifecycle. The two reference rows under `ModuleMgrForUser` remain classified by their firmware library. Protected disc formats and the device-gated block-splitting loader remain separate compatibility gaps.

## Verification

- The regression initially failed on the missing `CE0A74A5` import in both guest engines. It now opens a mounted `disc0:` PRX, loads it using kernel options, reads its extended module record from both kernel and user memory, checks the existing user pointer restriction, and unloads the PRX. It also checks the previous kernel lookup of the shared module provider.
- The build, 958 unit tests, and 12 local server tests passed. `modules/startoptions/startoptions`, `modules/startresult/startresult`, and `modules/loadexec/loader` passed on the JIT and interpreter.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
