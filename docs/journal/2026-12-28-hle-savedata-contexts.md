# Initialize and clear the PSP savedata work records

## Changes

- `sceSdSetIndex` initializes the 40-byte work record with the requested mode and clears its remaining fields. `sceSdCleanList` clears the 24-byte record used by the companion API. Both use the firmware range error and resolve through the user and driver libraries. These calls manage guest work records. The remaining streaming savedata operations still need direct import coverage. [uOFW context routines](https://github.com/uofw/uofw/blob/master/src/kd/chnnlsv/chnnlsv.c) · [Firmware libraries](https://github.com/uofw/uofw/blob/master/src/kd/chnnlsv/exports.exp)

## Verification

- Both guest modes first failed at the missing initializer. The regressions now verify the exact record bytes, both libraries, preserved adjacent memory, and rejection of truncated records.
- The build, 994 unit tests, and 12 local server tests passed. `utility/savedata/autosave`, `utility/savedata/loadbroken`, and `utility/savedata/initstatus` passed on the JIT and interpreter. Those captures exercise the existing savedata utility behavior. The dedicated guest fixture verifies the lower-level context imports.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
