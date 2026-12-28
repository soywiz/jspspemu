# Stream PSP savedata ciphers through guest work records

## Changes

- `sceSdCreateList` initializes a 24-byte record from a supplied header or generates a header for a new file. `sceSdSetMember` applies the stored cipher state to aligned data and saves the next block counter. Both imports resolve in the user and driver libraries. Whole-file savedata uses the same block processing and still verifies its tag before decrypting. [Firmware context and calls](https://github.com/uofw/uofw/blob/master/src/kd/chnnlsv/chnnlsv.c) · [Jpcsp savedata adapter](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceChnnlsv.java)

## Verification

- Both guest modes first failed at the missing initializer. The first implementation run exposed a fixture comparison that read 18 bytes from a 19-byte plaintext. Using the vector's actual length confirms the three pinned PSP payloads. Both engines also verify six generated-header round trips, across independent calls, a copied context, and the 2048-byte chunk boundary, plus the alignment error and cleanup.
- The build, 1017 unit tests, and 12 local server tests passed. `utility/savedata/autosave`, `utility/savedata/loadbroken`, and `utility/savedata/initstatus` passed on both engines. The even mode round trips use the emulator's virtual fuse profile. Physical console-specific round trips remain outside this coverage.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
