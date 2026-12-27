# Unresolved exports from the recovered addition list

## Inventory

Compared the 658 recovered module/NID pairs with the integrated runtime registry. At `28dfa0d9`, 636 pairs resolved and the following 22 remained absent. These are the individual boundaries of the historical recovery. The broader runtime audit includes other missing reference candidates.

| Library | NIDs | Reason the recovery is incomplete |
| --- | --- | --- |
| `ThreadManForUser` | `0E927AED` | The timer-return entry logs an unexpected call in PPSSPP and has an empty handler in Jpcsp. The current scheduler uses its own guest callback return path. |
| `sceAudio` | `210567F7`, `80F1F7E0` | Both references return success without an audio lifecycle operation. |
| `scePower` | `2B7C7CF4`, `7FA406DD`, `AC32C9CC`, `DB62C9CF` | The cloud implementation scheduled host timer notifications. PPSSPP and Jpcsp leave suspend and standby transitions unimplemented. Guest transition ordering, cancellation and device effects need hardware evidence. |
| `sceSuspendForKernel` | `090CCB3F`, `3AEE7261`, `EADB1BD7` | The existing user exports reproduce the return values in `power/power`. Their lock and idle semantics remain unmodeled, so the kernel copies were left unresolved. |
| `sceUsbMic` | `45310F07`, `B8E536EB` | Both references return success without applying initialization parameters. Capture itself is covered by the five restored USB microphone imports. |
| `sceVaudio`, `sceVaudio_driver` | `27ACC20B`, `346FBE94`, `504E4745`, `CBD4AC51`, `E8E78DC8` in each library | Buffering depth, audio effects, automatic level control and the Media Engine parameter need an observable playback model. The recovered setters primarily validate arguments or store a value without changing output. |

## Verification

- Matched the historical list against the runtime audit by the exact library and unsigned NID. Inspected the corresponding handlers in PPSSPP `29f0a23` and Jpcsp `00ac4d6`. The USB initialization, power, audio and timer cases have explicit placeholder evidence. The Vaudio calls have partial observations in PPSSPP's firmware notes.
- Runtime coverage can be checked with `npm run -s hle:compare -- <ppsspp-dir> <jpcsp-dir> --all --json`. A successful lookup establishes registration. The batch journals record the guest tests and reference behavior used for each implementation.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
