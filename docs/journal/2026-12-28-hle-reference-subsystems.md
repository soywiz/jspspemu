# Review remaining hardware, firmware, and network candidates

## Findings

- Reviewed 34 module and NID pairs. The reference entries include fixed returns, placeholder output structures, and behavior tied to hardware or firmware that the current emulator does not model. Each reviewed pair remains in the pending list with its evidence. [HLE review table](../hle-reference-reviews.tsv)
- The networking review traced the matching server queries to generated IDs and a synthetic callback. The hardware review traced the infrared path to an Android transmitter interface and the USB charging argument to an ignored parameter. POPS launch and its SysMem callbacks depend on a resident PS1 firmware runtime. [PPSSPP matching](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceNp2.cpp) · [PPSSPP infrared](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceSircs.cpp) · [Jpcsp USB](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceUsb.java) · [Jpcsp POPS](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/scePopsMan.java)
- The ARK extra start hook is called by ARK's patched firmware boot-start wrapper. The normal module start HLE and its existing start notification remain separate behaviors. [ARK-5 init](https://github.com/PSP-Arkfive/ARK-5/blob/14555ded750776e05b5915a2da2e34586e1f7043/SystemControl/src/init.c) · [PPSSPP SystemCtrl](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/SystemCtrl.cpp)

## Verification

- Ran `npm run hle:compare` with PPSSPP `29f0a23`, Jpcsp `00ac4d6`, and `--missing --review` before and after the table update. The 423 raw pending pairs were identical. Candidates awaiting review fell from 89 to 55. The 34 reviewed entries remain unavailable or partial in JSPspEmu.
- The audit and `git diff --check` passed. This checkpoint changes only the review table and journal. Later work on these pairs needs the missing transport, device model, resident firmware, or confirmed ABI named in the table.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
