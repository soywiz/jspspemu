# Restore saves made before the GE render target cache existed

## Problem

A Puyo Pop Fever snapshot closed the game on iPhone when the first resumed draw tried to update the cached framebuffer registers. Version 1 snapshots from before the target cache have no register view or cache markers. The portable decoder restores the saved object's fields exactly, which removed those fields from the live GE object. The first draw then failed when it assigned the framebuffer stride.

## Change

When the GPU section predates the cache, restore a zeroed register view bound to the current GPU and mark its sprite and VRAM translation checks invalid. The next actual draw recalculates the target coverage. The loaded guest registers and pending target ranges still come from the snapshot. Twelve-word and fifteen-word cache payloads continue through their existing paths.

## Verification

- A unit test built a snapshot without the cache fields. It failed with an undefined register view on the first draw before the migration. It now verifies that the first draw tracks the restored target and keeps a nearby unrelated address outside its coverage. The existing twelve-word, fifteen-word and malformed-size tests also passed.
- A local copy of the European Puyo Pop Fever checkpoint with the pre-cache layout reproduced the exact `last[0] = data3[157 /* FRAMEBUFWIDTH */]` error in WebKit. After the fix, the same checkpoint reached the match and accepted the recorded rotation and movement inputs with shared and separate GE workers. The original, unchanged checkpoint also resumed.
- Replayed the older layout in the Wasm, JavaScript dynarec and interpreter modes using headless WebKit with the iPhone 15 Pro viewport on macOS. Chrome also passed with Wasm. Physical iPhone verification remains open.
- The production build and all 1,793 unit tests passed. The local HTTP serving check initially hit the sandbox's loopback restriction. All 14 server checks passed with local bind access.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
