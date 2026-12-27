# Integration verification after registry and controller recovery

## Verification

- Ran a fixed checkout at `6a2190b8` with the pinned PSP fixtures and Deno 2.9.9 on macOS. The Node unit bundle passed 751 of 751 and all 12 local server tests passed.
- Five of the six integration shards passed outright. The shards passed 804 of 805 cases in total. `intr/enablesub` logged an extra handler invocation under parallel load, then passed in isolation against the same executable. All 805 cases had a passing run across the shards and retry.
- Later focused trials on the same host passed the five PSP audio cases, the two DMA and cache cases and the two module-loader cases after the respective HLE batches. The USB and DMA exports also have dedicated MIPS import tests in the Node suite.

## Remaining risks

The interrupt output mismatch occurred during a concurrent fixture run. The individual rerun establishes reproducibility of a passing result, and the cause of the extra invocation remains unverified.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
