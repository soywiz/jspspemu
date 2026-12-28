# Implement the PSP SSL memory pool lifecycle

## Changes

- Implemented `sceSsl` NIDs `957ECBE2`, `191CDEFF`, `B99EDE6A`, and `0EB43B06`. Init reserves a guest RAM partition and End releases it. The two queries report the configured capacity and allocated bytes in the pool.
- Both pinned references use the requested capacity for the maximum and a dummy half-capacity figure for current use. The emulator reports actual allocation instead. No TLS session consumes this pool yet. The code checks guest output addresses before writing. The handling of invalid query pointers on PSP hardware remains unverified.

## Verification

- Both guest tests initially failed at the missing SSL End import. They now pass invalid sizes, failed allocation, duplicate initialization, capacity and usage queries, pointer checks, release, and reinitialization. The measured guest free-memory changes match the requested sizes.
- The build, 928 unit tests, and 12 local server tests passed. `net/inet/offline`, `net/inet/sizes`, `sysmem/kernel/heap`, and `sysmem/kernel/partitions` passed on the JIT and interpreter. Those captures exercise neighboring heap and networking behavior. The pinned catalog has no direct SSL memory pool capture.
- After integrating the concurrent linked-Wasm changes, the build, 930 unit tests, and 12 local server tests passed. The combined tree passed `net/inet/offline` and `sysmem/kernel/heap` on the JIT and interpreter, and `cpu/vfpu/vrot` and `cpu/vfpu/prefixes` on Wasm.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
