# Identify the Game Update call used by Patapon 3

## Finding

The European Patapon 3 disc `UCES01421` imports the four `sceGameUpdate` lifecycle NIDs. In the loaded executable, the update worker clears a 16-byte stack record and writes 16 into its first word. It calls `sceGameUpdateInit` with `a0` set to zero. On a nonnegative result, it passes the record to `sceGameUpdateRun`, preserves the syscall return value, calls Term and copies the full record into the game object. Its cancellation path calls Abort and waits briefly for the worker. The two additional Jpcsp placeholders do not appear in the executable's imports.

PPSSPP `29f0a23` and Jpcsp `00ac4d6` define Run without the result pointer and return zero without checking for an update. The ledger records the 16-byte ABI evidence and keeps the entry pending. The disc confirms the pointer and record size. The meanings of the last twelve bytes and the firmware result codes still need independent evidence. [PPSSPP Game Update](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceGameUpdate.cpp), [Jpcsp Game Update](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceGameUpdate.java)

## Verification

- The normal PSP ELF loader resolved the four exact library and NID pairs. Disassembling the branch targets and call delay slots established the two arguments and the result copy. The imported functions remain explicitly unimplemented.
- The default browser player booted the disc in Chromium with Wasm and ran its initial setup in a temporary profile. The trace reached the PlayStation Network supplemental terms screen before any Game Update call. The session ended there.
- A request for the public version manifest at the PlayStation metadata host failed certificate validation. No server response was obtained, so the manifest format and live update results for this disc remain unverified.

## Execution metadata

- Date is 2026-12-30.
- Provider is OpenAI.
- Exact model is Unavailable (not exposed by runtime).
