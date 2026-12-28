# Report the sampled Hold switch through Syscon

## Changes

- The Syscon driver reports the Hold bit from the PSP controller sample and dispatches guest GPIO callbacks on rising and falling edges. Registration uses the existing Syscon callback validation and calling convention, including the saved global pointer. The controller listener and queued callback use serializable state callbacks.
- The original NIDs and nine remaps per function follow the firmware export history. The uOFW handler uses the Hold state extracted from the Syscon key sample. The emulator's source is the corresponding bit from its input contributors. Physical switch debouncing and host profiles that expose no Hold input were outside the fixture. [Firmware export history](https://pspdev.github.io/psplibdoc/modules/syscon.prx_sceSyscon_driver.html) · [uOFW Syscon implementation](https://github.com/uofw/uofw/blob/master/src/syscon/syscon.c)

## Verification

- Both guest modes first failed at the missing original Hold status import. The regression now drives the actual controller sampling path and checks both NID generations, callback arguments and GP, one notification per edge, invalid callback validation, and deregistration.
- The build, 969 unit tests, and 12 local server tests passed. `ctrl/ctrl`, `ctrl/sampling/sampling`, and `ctrl/idle/idle` passed on both engines. These captures cover ordinary controller behavior. The dedicated guest regression covers the Hold imports.
- After rebasing onto the concurrent interrupt syscall changes, the build, 970 unit tests, and 12 local server tests passed. The valid comparison set used `ctrl/sampling/sampling`, `intr/suspended`, and `threads/scheduling/scheduling` because the initially selected `threads/dispatching/basic` PRX is absent. All three passed on the JIT. The interpreter passed the interrupt and scheduler captures. Sampling initially printed `[x]` in place of `[r]` on line 18 with the same return value. The focused case passed on the combined tree and on the concurrent parent.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
