# Avoid scanning RAM textures on every GE upload

## Problem and investigation

In Attica, roughly 11,600 VRAM uploads per second tested 2.84 million pending batches for texture hazards. None needed a snapshot in that sample. Checking the actual views showed roughly 27,700 RAM-backed textures and 11,400 batches without a base view per second. A separate experiment replacing linked Wasm dispatch with indirect tail calls did not improve the fight and was dropped.

## Change

Index the newly queued batches on demand by whether any texture level can overlap physical VRAM. Keep the existing exact byte checks and snapshot sharing for candidates. Discard the index when materializing textures and key it by submission outside serialized state. Render target hazards still force a barrier.

## Verification and risks

The new regression counted two unnecessary scans before the change and zero after. A mipmap queued between uploads kept its prior bytes even though only its tail overlapped the destination. Build, 278 unit tests and five WebGPU PSP tests passed. Slot 2 still ran through combat. The additional CPU instrumentation in that run precludes attributing an FPS delta to this change. A workload dominated by live VRAM textures can still require a full scan.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
