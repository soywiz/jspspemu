# Puyo Pop Fever menu and gameplay throughput

## Problem

The game could start but still slowed down in menus and gameplay. The user reported 33 to 55 FPS in a live match and supplied save states for the affected scenes.

## Changes and investigation

The repeated save-state runs separated CPU pacing, texture decoding, and GPU work. The scheduler accounts for callback polling and paces the guest clock (`3705e8c`), dispatches short timers without adding an entire browser tick, and applies the idle lead consistently when rounding timers (`ae4bb64`, `fae9b1b`). Save-state reload can reuse unchanged compiled CPU code (`09c9bd1`). VBlank's interrupt line is available before save bindings are captured (`9a8e89e`).

GPU improvements batched small submission fences, reused decoded texture uploads, and reduced copying in swizzled and four-bit decoding (`26f4b2e`, `29151da`, `1ac672c`, `f4a0527`). The timing tests use a shared temporary property override helper after the user's request to restore `performance.now` cleanly (`3f08392`). Moving texture decoding to GPU compute was discussed. The recorded wins came from the measured CPU and WebGPU paths.

## Verification

The recorded interpreted dispatch-wakeup and multi-VBlank checks both passed. The targeted mipmap and display-list checks also both passed. The browser investigation targeted gameplay as well as the menu and used the selected save slot.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
