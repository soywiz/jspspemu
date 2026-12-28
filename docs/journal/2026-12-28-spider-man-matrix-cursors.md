# Keep GE draw batches open across matrix cursor writes

## Investigation

The [GE enqueue trace](2026-12-28-spider-man-ge-enqueue-latency.md) found the GPU worker busy processing earlier display lists when the CPU submitted a new list. In the first Spider-Man 3 encounter, an opcode trace attributed 2,663 batch boundaries across eight large transfers to `WORLDMATRIXNUMBER`. Many of those draws had identical matrices. The game selects the first element before rewriting an existing matrix.

PPSSPP updates the upload cursor directly and flushes if a subsequent data command changes a stored element. Jpcsp likewise separates starting a matrix upload from writing its values. [PPSSPP GPUCommon.cpp](https://github.com/hrydgard/ppsspp/blob/29f0a23/GPU/GPUCommon.cpp#L1713-L1764) · [Jpcsp VideoEngine.java](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/graphics/VideoEngine.java#L4377-L4420)

## Change

Matrix-number commands select the next write index for the bone, world, view, projection and texture matrices without ending a draw batch. A matrix-data command still flushes before changing an element. Existing cursor storage and increment rules apply to both cases.

## Verification

- The new regression exercises all five cursor commands. Before the change the first case produced four draws. Now each case produces two draws with the expected triangle indices, associates them with the correct matrix values, and exposes the final cursor position.
- Build, 879 unit tests, 12 serving tests and 10 PSP fixtures for GE context, register queries, callbacks, queues, transforms, lighting, shade mapping and primitives passed.
- Alternated six replays of 126 guest vblanks in Chromium, restoring European slot 1 and applying the same heavy attack input at 4×. The number of batches sent to the renderer across the replay and its lead-in fell from 217,215 to 170,685 (21.4%). Both versions sent 628 transfers. Median replay time fell from 4,302 ms to 4,229 ms (1.7% higher throughput), and median wait for enqueues fell from 786 to 705 ms. All six end-of-window captures were byte-identical.
- An initial worker probe accidentally instrumented another dispatch table containing the same BASE opcode. It produced identical batch counts in both modes. The repeated probe targeted the display-list opcode switch and confirmed an active change through exact batch counts.
- Repeated the comparison with the built worker and reversed the order. The matched windows again produced 217,215 and 170,685 batches and identical captures. One control window with six fewer enqueues was excluded. The wait fell from a median of 783 to 714 ms. Elapsed replay time was within the variation between runs. Across the two series the median replay times were 4,291 and 4,232 ms.
- This is a measurement of the first encounter. Spider-Man 3 remains in the slow category.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
