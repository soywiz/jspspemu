# Stream PSP savedata authentication tags through guest work records

## Changes

- `sceSdRemoveValue` updates the savedata MAC from any sequence of guest buffers. `sceSdGetLastIndex` finalizes the tag using the optional application key and clears the work record. The CBC chain, retained block, and byte count live in the 40-byte firmware structure. Both firmware libraries resolve these imports. [Firmware context and calls](https://github.com/uofw/uofw/blob/master/src/kd/chnnlsv/chnnlsv.c) · [Firmware exports](https://github.com/uofw/uofw/blob/master/src/kd/chnnlsv/exports.exp)
- The streaming calls reuse the existing savedata MAC and virtual fuse profile. Ordinary savedata loading still uses authenticated whole-buffer decryption.

## Verification

- Both guest modes first failed at the missing update import. They now reproduce pinned PPSSPP tags for modes 1, 3, and 5, and the previous emulator's whole-buffer SFO tags for modes 2, 4, and 6. The guest regression checks the firmware record's field order, copying an active record, empty input, input past one internal chunk, and range and context-size errors.
- The build, 1015 unit tests, and 12 local server tests passed. `utility/savedata/autosave`, `utility/savedata/loadbroken`, and `utility/savedata/initstatus` passed on both engines. The even mode checks use the emulator's virtual fuse profile. Physical console-specific records remain outside this coverage.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
