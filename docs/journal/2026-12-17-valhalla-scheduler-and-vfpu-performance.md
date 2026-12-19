# Valhalla Knights in-game pacing and CPU work

## Problem

Valhalla Knights was slow in Sun Plaza and in battle. The developer panel reported heavy GPU uploads, and Chrome profiling showed bursts of work separated by idle intervals. A later saved battle ran at roughly 15 to 17 FPS according to the user.

## Changes and investigation

The investigations separated guest frame rate, host-presented frames, scheduler waits, and the work requested by GPU submissions. Browser VBlank was tied to the PSP scheduler clock (`15b8d35`), CPU slices could yield through the host task queue (`23a3e5b`), and compiled blocks inlined the common cycle check (`19f1f73`). CPU cache reuse and skipping unused SAS channels further reduced per-frame CPU work (`2640b9f`, `b685b48`).

The bitwise VFPU dot-product path reproduces PSP floating-point results. A separate fast path reduced overhead for gameplay while retaining the precise behavior for tests (`e17f8d9`). Raising the requested FPS target before checking the title's own cadence was avoided. The working target for the battle became 30 FPS, as requested after checking the difference between 30 and 60.

## Verification

The retained Sun Plaza package includes the battle profiler, before-and-after CPU builds, and a recorded 172-of-172 unit run. The available evidence does not establish one 30 FPS figure for every battle scene.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
