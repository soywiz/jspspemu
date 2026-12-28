# Implement KUBridge module operations and cache invalidation

## Changes

- Registered `24331850`, `219DE4D2`, `4C25EA72`, and `4B321167` in `KUBridge`. These use the emulated model, the calling CPU's instruction cache, the existing PRX loader, and the guest module manager respectively. The descriptor query copies the first `0x9c` bytes of the live record, matching the pinned PPSSPP contract.
- Classified two already implemented `sceNetAdhocctl_lib` handler operations and the public `sceNetAdhocctlConnect` as working under their firmware libraries. Classified two PPSSPP callback sentinels as emulator internals.

## Verification

- The guest fixture failed at the missing model NID on both engines before the change. It now verifies model parity with the firmware syscall, instruction cache invalidation, loading a pinned child PRX through the emulated filesystem, the copied descriptor contents and bounds, and the not-found result after unloading.
- The build, 934 unit tests, and 12 local server tests passed. `modules/startoptions/startoptions`, `modules/loadexec/loader`, and `cpu/icache/icache` passed on the JIT and interpreter. Those captures use the regular PSP APIs. The KUBridge fixture provides direct import coverage. Custom firmware hardware tests are unavailable. The separate `kuKernelCall` import is still pending.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
