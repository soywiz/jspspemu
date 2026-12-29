# Identify WipEout Pure's legacy Game Sharing request

## Verification

After fixing the MPEG profile transition, the European disc reached the main menu. Selecting WipEout Pure in Teasers submitted `sceUtility/0xC492F751` with a 0x54-byte parameter block. The emulator returned `0x80110003`, and the receiving browser stayed at discovery. [European WipEout Pure manual](https://db.hfsplay.fr/files/2020/04/30/Manual_DHsSBAh.pdf#page=7)

A second local browser run verified that offset 0x44 is an address in guest memory and offset 0x48 points inside the `WO_Game` module. Offset 0x4c started at zero and the word at 0x50 was nonzero. The observed fields match Jpcsp's annotations for an upload callback and its context. The callback's behavior and the contents pointed to by the final word still need validation. [Jpcsp Game Sharing structure](https://www.javatips.net/api/jpcsp-master/src/jpcsp/HLE/kernel/types/SceUtilityGameSharingParams.java)

The captured `utility/dialog/sizes` fixture recognizes 0x50, 0x54 and 0x64 as separate request sizes and skips their execution. The current implementation sends 0x64-byte file and memory requests through the serverless path. WipEout Pure's 0x54-byte callback request remains partial in the audit. Transfer and multiplayer handoff remain unverified for this request.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
