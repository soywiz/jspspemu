# Run SAS grain commands through the Media Engine driver

## Changes

- The Media Engine command imports run the existing SAS mixer for commands `0x100` and `0x101`. The 6.60 wrapper exports call the same driver. The caller's output address is checked for the complete grain and the existing SAS timing and volume behavior apply. Jpcsp implements both SAS commands while acknowledging several additional ME commands without executing them. The new dispatcher returns an unsupported-mode error for commands beyond the verified SAS path. [Jpcsp ME dispatcher](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceMeCore.java) · [Firmware driver exports](https://pspdev.github.io/psplibdoc/modules/me_wrapper.prx_sceMeCore_driver.html)

## Verification

- Both guest modes first failed at the missing Media Engine import. The regression now checks the grain rendered by the driver, PCM scaling through the wrapper, initialization, null output and unsupported command errors, and output bounds.
- The build, 986 unit tests, and 12 local server tests passed. `audio/sascore/sascore`, `audio/sascore/pcm`, and `audio/sascore/outputmode` passed in the JIT and interpreter. Those captures use the regular SAS entry points. The guest regression verifies the exact ME imports.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
