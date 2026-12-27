# Kernel game information from the loaded PSP title

## Change

- `sceKernelGetGameInfo` returns one stable 220-byte PSP kernel block across its firmware aliases. The normal PBP and disc loaders populate the game's PARAM.SFO fields. The SDK and compiler setters update an existing block, and the UMD cache setter stores the firmware's metadata flag and value.
- The 6.x `sceKernelSetParamSfo` variants update bounded product, savedata and version fields along with the parental level and boot metadata. The [uOFW layout and setter](https://github.com/uofw/uofw/blob/master/src/kd/sysmem/misc.c) establish the seven-argument ABI for these NIDs. Earlier firmware uses a separate NID family with an unverified ABI and remains unresolved.

## Verification

- Two guest syscall regressions failed on the missing game-info import and now pass on both CPU backends. They verify the same pointer across firmware aliases, live version updates, metadata flags, bounded strings and clearing by the setter. The bundled Cube ISO also reports its real product ID and required firmware through the native loader.
- Build, 807 Node tests, 12 server tests, four PSP fixtures on the JIT and two PSP fixtures on the interpreter passed. The pinned audit reports 720 unresolved candidates, down six from the preceding checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
