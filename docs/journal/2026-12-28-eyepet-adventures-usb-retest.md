# Retest the EyePet Adventures USB startup

## Verification

Booted the European EyePet Adventures ISO in isolated Chrome on `12080b12` with the current USB camera implementation. The game reached the unimplemented PSP function dialog for `sceUsbAccGetAuthStat`, library `sceUsbAcc`, NID `0x79A1C743`, before it presented a game frame. The [December 27 triage](2026-12-27-untested-psp-triage.md) recorded the same call with a synthetic browser camera attached.

The [PSP SDK](https://pspdev.github.io/pspsdk/pspusbacc_8h.html) documents this call as checking authentication of a connected accessory. Browser camera access covers video input. The title still belongs in `0. no-boot`.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
