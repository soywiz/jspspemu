# Load flash applets through the private Utility library

## Changes

- `sceUtilityAppletLoadModule` opens the mapped `flash0:` module through the existing PSP module loader. The nine known names follow Jpcsp's table. The private unloader uses the normal guest module UID and lifecycle rules. Registered the original and remapped exports in `sceUtility_private` for eleven firmware generations. [Firmware exports](https://pspdev.github.io/psplibdoc/modules/utility.prx_sceUtility_private.html) · [Jpcsp applet loader](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUtility.java)
- The loader uses files supplied by the mounted guest flash. The test mounted a PSP PRX fixture at the applet path. The original Sony applet binaries and their dependencies were unavailable for execution checks.

## Verification

- Both guest modes first failed at the missing modern import. They now load a real fixture from mounted flash through both NID generations, check kernel options, start and stop the loaded PSP module, and verify missing modules, unknown names, invalid UIDs, and unload while started.
- The build, 984 unit tests, and 12 local server tests passed. `modules/loadexec/loader`, `modules/startoptions/startoptions`, and `modules/startresult/startresult` passed on both engines.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
