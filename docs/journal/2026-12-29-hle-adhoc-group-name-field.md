# Read the fixed-width PSP Ad Hoc group name

## Problem

The European release of Bomberman opens its Game Sharing menu by calling `sceNetAdhocctlConnect` with the eight-byte group `GameShar`. The byte immediately after the field was `0x01`. The HLE read it as part of the name and returned `0x80410B04`, leaving the game on a black screen before it could advertise a share.

## Change

`sceNetAdhocctlConnect` and `sceNetAdhocctlCreate` now read a maximum of eight guest bytes, stopping at an earlier NUL. The existing alphanumeric validation still applies within the field. PPSSPP checks the same eight bytes. Jpcsp declares both guest parameters with an eight-byte maximum. [PSP SDK Ad Hoc API](https://pspdev.github.io/pspsdk/pspnet__adhocctl_8h.html)

## Verification

The reproduced guest import failed on the JavaScript dynarec, interpreter, and Wasm before the correction. All 15 focused Ad Hoc control tests passed afterward. Four selected PSP captures passed, including Ad Hoc control, the paired lobby, and both utility dialog captures. Game Sharing transfer and game boot are checked separately from this correction.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
