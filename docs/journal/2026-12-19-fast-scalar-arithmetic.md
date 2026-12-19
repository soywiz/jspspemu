# Use the float register store to round fast scalar operations

## Problem

During the Attica encounter, scalar arithmetic in the JavaScript dynarec paid for PSP exception tracking even with Fast selected. Timing every GE command and CPU step also affected the benchmark.

## Change

Fast now emits native add, subtract, multiply and divide for scalar float registers. The destination rounds to float32. Each instruction checks the current precision, rounding mode, exception enables and flush mode so a cached block can switch paths immediately. The developer panel describes the tradeoff. Games that read FCR31 exception flags or depend on a specific NaN payload should use Accurate, which remains the core default.

## Investigation notes

Allowing 32 GPU submissions before fencing reduced time spent waiting for the queue but the busy intervals fell to 87–88% of real time. Kept the existing limit. Removed the per-call profiling wrappers from the local measurement build and sampled the guest clock and presented frames once per second.

## Verification

- The new regression first failed on the sticky inexact flag. It now covers the four results, precision changes, upward rounding, exception enables and subnormal flushing in one cached region.
- Build, 263 unit tests, server isolation and ten PSP cases in both dynarec and interpreter passed. Switched Fast to Accurate and back in the running browser.
- At 2×, seconds 5–20 after loading slot 2 went from 92–93% to 97–98% of real time. Moving and attacking still dropped to 83–88% after warm-up.
- A separate eight-second recording covered an eight-hit combo. All 144 displayed surfaces advanced in order with no RAM fallback or switch of display mode.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
