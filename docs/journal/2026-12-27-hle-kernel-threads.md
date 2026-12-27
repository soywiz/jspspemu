# Kernel thread mode, suspension and extended stacks

## Change

- Added four functions with six reference library/NID combinations. The mode queries distinguish user and kernel threads. Bulk suspension preserves wait status and excludes the caller, dormant threads and kernel threads.
- The kernel stack import runs the guest callback on a temporary kernel partition stack and restores the original stack on return. PSPSDK describes the first parameter as a preset type. PPSSPP `29f0a23` uses a 16 KiB stack across presets. Jpcsp `00ac4d6` instead treats it as a byte count. The current model follows PPSSPP's size and leaves hardware-specific preset differences unresolved. [PSPSDK kernel thread API](https://pspdev.github.io/pspsdk/pspthreadman__kernel_8h_source.html)
- The interpreter previously fetched an instruction immediately after restoring an extended stack's return PC. If that PC was the interrupt-return marker, it advanced to the callback-return marker and failed. Both interpreted execution entry points now dispatch the restored PC before fetching an instruction.

## Verification

- Four guest-stub tests failed on missing imports before the change. The interpreter stack case then reproduced the callback-return failure and passed after the PC dispatch fix. The final Node unit bundle passed 775 of 775 and the server suite passed 12 of 12.
- The `test_interpreted` project entry point passed six selected cases on both backends, covering stack space, suspension, thread termination, callback dispatch and VFPU branching. The new guest callbacks verify the active stack partition, argument, return value and restored stack pointer.
- The pinned audit reports 786 unresolved reference candidates. The new thread exports were outside the original cloud checkpoint.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
