# Allow reuse of consumed GE commands while FINISH is in transit

## Problem

The translated Kurohyou 2 CHD stopped at the first spinner. Pausing the CPU worker repeatedly caught a deliberate two-instruction loop at 0x08afc45c in a vblank callback. Guest stdout reported a display list overrun, with a negative size of -2147483616 against a 194560-byte limit.

## Investigation

The second enqueue at 0x4905ce40 returned ERROR_BUSY (0x80000021). A later stall update returned 0x80000020, which the game treated as a size. DrawSync in interrupt context correctly refused to block. Polling interrupts earlier did not fix the race. FINISH and END had already consumed the buffer, but interrupt sequence 3 was still in the mailbox. A first change covered that interval and reached the menu. Fast-forward then exposed another interval after END while rendering was still outstanding.

PPSSPP ee224a78 in GPU/GPUCommon.cpp checks duplicate addresses and stacks against active lists, taking pending FINISH delivery into account. Jpcsp 00ac4d6d in sceGe_user.java also rejects duplicate active lists for newer SDKs. Removing duplicate checks globally would break that behavior.

## Change

The list runner permits requeueing when FINISH is waiting on the renderer or the CPU has not yet claimed that specific mailbox interrupt. The old list stays linked for ordered callback delivery. Pending signals, active callbacks, stalled lists and further queued duplicates retain their busy checks.

## Verification

- Both regressions in test/gpuTest.ts failed independently before their respective changes. The final build passed 643 unit tests, 12 web tests and 14 PSP GE and display-list cases.
- Chrome with WebGPU at 4× reached the title, created Save Data01, then loaded it on a fresh boot. Story progressed through the opening, including fast-forward during the comic sequence. At normal speed the character responded to movement on the Kamurocho street at 30 FPS. Combat and longer sessions remain unverified.
- Both captures use the same local CHD, no input and about five seconds from opening the file. The original boot stayed on the spinner indefinitely. The first mailbox fix reached the autosave notice.

![Boot stalled on the spinner](images/2026-12-23-kurohyou-finish/before.png)

![Autosave notice after command buffer reuse](images/2026-12-23-kurohyou-finish/after.png)

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
