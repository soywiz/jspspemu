# Let WipEout Pulse advance the GE stall while a draw is being encoded

## Problem

The CPU issued about 10,900 stall updates per second near the Moa Therma White starting grid. Even a successful shared exchange could wait for an entire WebGPU submission. The worker spent much of that time encoding a draw inside the same list, with command fetch already stopped.

## Change and investigation

Use the existing stall word as a live register during a mid-list read barrier. Only the list that received the current successful offer can enter this mode. If an update won the race before the barrier, install its address and acknowledge it first. While the worker encodes the draw, forward updates to this register can finish immediately. Close the register atomically and apply its final address before command fetch resumes.

This matches the active-list address update in [PPSSPP](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/GPUCommon.cpp#L716-L731) and the synchronized address replacement in Jpcsp's sceGe_user. FINISH, release, intervening messages, VRAM changes, translation changes and different lists retain their ordered paths.

Increasing the spin limits to 32,768 and 16,384 iterations reduced port traffic but measured 25.90 FPS against 26.22 FPS originally. Extending the offer across later asynchronous render continuations made little difference compared with the synchronous barrier alone. Neither experiment was kept.

## Verification

- The first regression initially missed all in-draw updates. Two workers sharing a mailbox now exercise a request racing the barrier, forward and reverse addresses, release, list and VRAM changes, and FINISH. A register write between the old and new addresses verifies actual list progress. The build, 323 unit tests, server checks and 21 PSP GE queue, interrupt and signal cases passed.
- At 2× from isolated slot 4, holding accelerate during guest seconds 71–81 measured 26.22 FPS before and 29.81 and 30.70 FPS after. Time inside stall commands fell from 435 to 315 and 307 ms per second. The third presentation from the restored grid matched pixel for pixel. Production samples were 29 and 33 FPS.
- The gain is strongest at the grid. The instrumented pack still dipped to 22 FPS. The 74–79 s interval measured 24.60 and 25.38 FPS before and after, with timing differences between runs. Keep the game in the slow folder. About 87 updates per second carried CPU VRAM writes and took 178 ms in total per second. List producers that reuse command memory during a render remain a timing risk.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
