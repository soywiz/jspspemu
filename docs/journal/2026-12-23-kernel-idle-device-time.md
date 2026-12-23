# Preserve device time across an idle wakeup

## Problem

The UMD suite once measured 13,162 µs between starting a cached asynchronous 128 KiB read and its callback, below the expected 31,207 µs. A full rerun and eight separate ISO suite runs passed. This did not identify a drive transfer error. Inspection of the [kernel clock](../../src/hle/manager/kernelclock.ts) exposed a deterministic way to lose time when a device advances the clock while a host timer is armed.

## Change

The idle timeout advances to at least the guest deadline, preserving later work already accounted for by a device. This matches the fast-forward and near-deadline paths. The scheduler still processes overdue events in queue order. PPSSPP's CoreTiming::Idle clamps negative idle cycles to zero. Jpcsp's Clock.nanoTime derives elapsed time from a monotonic source with paused time excluded.

## Verification and limits

A [mock timer regression](../../test/displayTest.ts) arms a 2 ms deadline, advances to 20 ms, then delivers the host wakeup. Previously the callback observed 2 ms. Now it observes 20 ms, with the next callback at 31.208 ms under both pacing modes. No drive timing constants changed.

Build passed. Each of the default, interpreted and Wasm runs passed 638 unit tests, 12 server tests and 13 selected PSP cases covering VBlank scheduling, asynchronous I/O and UMD. The timer regression establishes a clock bug independently of the original intermittent ISO result. The exact timing of the failed run was not captured.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
