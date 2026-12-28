# Decode legacy LZO1X streams through SystemCtrl

## Change

Both SystemCtrl libraries now resolve `0x76C382FF` and decode original miniLZO streams. The guest supplies the input length and receives the decoded byte count through an output pointer. The decoder limits writes to mapped guest memory and leaves the destination and length unchanged on rejected streams. PPSSPP's entry logs a placeholder and returns a fixed error. The ARK export tables confirm the user and kernel libraries. [PPSSPP SystemCtrl](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/SystemCtrl.cpp) · [ARK-5 exports](https://github.com/PSP-Arkfive/ARK-5/blob/14555ded750776e05b5915a2da2e34586e1f7043/SystemControl/exports.exp) · [LZO1X stream format](https://www.kernel.org/doc/html/latest/staging/lzo.html)

## Verification

- Both guest-import fixtures failed on the missing kernel export before the change. They pass through both libraries in the JIT and interpreter. Cases cover a 2 KiB sector, short and empty streams, overlapping and long-distance matches, truncated and trailing input, and the end of mapped RAM.
- An independent native miniLZO 2.10 harness compressed and decoded 330 synthetic inputs. The TypeScript decoder reproduced every byte. The native harness also confirmed the fixture with a reference 16,385 bytes back. [miniLZO](https://www.oberhumer.com/opensource/lzo/)
- Build passed. Unit and server results were 1049/1049 and 12/12. The PSP captures `misc/libc`, `misc/sdkver`, and `modules/loadexec/loader` passed on both engines. These captures cover adjacent behavior. The exact LZO ABI uses the guest-import fixture, and a mounted JSO disc remains unverified.
- After rebasing onto the concurrent callback change on main, build, 1050 unit tests and 12 server tests passed. The integration runner requires the complete PSP test path. The short `threads/callbacks` filter failed to locate a PRX. The three original captures and `threads/callbacks/callbacks` then passed on both engines.
- The pinned reference audit has 432 reviewed pending entries after resolving the kernel export. The SDK-confirmed user alias is outside the pinned candidate inventory.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
