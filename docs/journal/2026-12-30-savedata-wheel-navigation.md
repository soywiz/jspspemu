# Navigate PSP savedata slots with the mouse wheel

## Problem

The savedata selector supported navigation with directional inputs and thumbnail clicks. Rolling the mouse wheel or scrolling with a trackpad left the selected slot unchanged.

## Change

The wheel moves the savedata selection in the same direction as the corresponding Up or Down press. Small trackpad deltas accumulate within a gesture. Larger deltas and line-mode events move one slot at a time. The existing navigation keeps focus on the selected slot and stops at the ends of the list. A scrollable save description retains native wheel scrolling.

## Verification

- The browser regression failed before the change at the first wheel step. It now covers forward and reverse movement, pixel and line deltas, the first-slot boundary, focus, confirmation, and scrollable descriptions.
- Chrome and WebKit with WebGPU sent wheel events through a guest ELF's `sceUtilitySavedata` picker. Two down steps, one up step, a pair of small deltas, and Down on the keyboard selected the fourth slot. The result view identified the requested slot as `003`. This minimal guest returned a save error after receiving the selected slot. The separate PSP savedata autotests exercised file operations.
- Both browsers scrolled a long description on the bundled Sprite Sample page while the selected slot retained focus.
- The production build and all 22 PSP message-dialog and savedata integration cases passed.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
