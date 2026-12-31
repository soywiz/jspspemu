# Map wide RGB565 reads directly in WebKit

## Problem

At startup, the European LocoRoco release (`UCES00304`) reads 556,928 bytes from VRAM at `0x04000000`. The deferred color snapshot contains 272 rows of 512 RGB565 pixels. The fallback encoded and read a 512 × 544 canvas. In one fresh desktop WebKit trace that canvas call took 611 ms. Two later GE enqueue waits also coincided with GPU queue waits of 377 ms and 231 ms.

## Change

When a WebKit GE read barrier requests a large part of a full-width RGB565 snapshot, copy the existing packed rows into a reusable staging buffer and map the requested snapshot asynchronously. Keep that snapshot alive through the copy. The pending VRAM write still owns the merge with intervening CPU stores. The existing canvas path supplies pixels if mapping fails.

An initial RGBA8888 trial never activated for this read. Tracing the pending write confirmed RGB565 at pitch 512 and showed that the read barrier had reached the preparation hook.

## Verification

- On the prior build, the new WebGPU regression failed because a large read of a pending RGB565 snapshot returned no preparation promise. The updated test mapped a region whose first row was nonzero, verified every native word, checked preservation of a newer CPU store and verified snapshot release. All 42 framebuffer-restore cases passed.
- Three instrumented WebKit pairs returned the same checksum across all 556,928 requested bytes. The canvas read took 2.22–2.48 ms, and the native staging and map took 1.18–1.28 ms. The production implementation measured 1.44 ms against 2.64 ms in a separate pair. The longer cold pause did not recur in those pairs, and total boot time did not show a consistent improvement.
- The production WebKit boot and first-level replay captures matched pixel for pixel. The European release responded to tilt and jump, collected fruit, saved a local state at vblank 3,580, and restored it. All three 360-vblank replays of that state across the base WebKit build and the updated WebKit and Chromium builds presented 358 game images. The updated Chromium build retained the canvas read. Every run recorded zero JavaScript dynarec compilations and zero Wasm failures.
- The production build, all 1,823 unit tests, and six selected Wasm PSP fixtures for RGB565, transfers and palette access passed. Physical Safari and later levels remain outside this verification.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
