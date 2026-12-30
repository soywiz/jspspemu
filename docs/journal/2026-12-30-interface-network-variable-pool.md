# Interface network variable pool

## Problem

The original Ridge Racer network library imports lifecycle functions for a named kernel variable pool. The missing imports blocked that library's memory setup and teardown. The emulated public `sceNetInit` already services the HLE networking stack through its own allocator.

## Change

Export `0x0C391E9F` and `0x29ED84C5` from both PSP interface libraries. Creation reserves the `SceNet` kernel VPL in user RAM and returns its real UID. Deletion releases the pool and wakes any kernel waiters. The interface allocator, release functions, and statistic query use the VPL when the original PRX controls the pool. Kernel VPL allocation state and the interface high-water mark participate in save states.

## Investigation notes

Jpcsp's placeholder lists a partition argument followed by a size. Ridge Racer's original `pspnet.prx` setup passes a single size. The bundled `ifhandle.prx` passes that size to the kernel with a fixed partition ID of 2. Comparing execution through the original driver and the HLE imports also confirmed the byte counts that include VPL block overhead. For a request of `0x1001` bytes, both reserve `0x1100` bytes of partition space and report a usable capacity of `0xFE8`.

## Verification

- The new guest regression first failed with an unresolved NID on JIT, interpreter, and Wasm. It now verifies the kernel UID and name, allocation and exhaustion, statistics, packet fragment release, and restoration from a save state on all three.
- Ridge Racer's original pool setup and teardown helpers and its public statistic wrapper ran through the HLE imports on all three engines. Direct calls through the PRX import stubs matched the firmware results for zero size, allocation overhead, release, pool exhaustion, and status after deletion.
- Build and unit suites passed. Twelve captured PSP variable-pool cases, offline Inet, and two-console Ad Hoc passed on each engine.
- The pinned audit reports 558 pending pairs and zero missing registrations. The lifecycle imports came from Jpcsp placeholders outside that pending count. End-to-end Ridge Racer multiplayer and the remaining firmware interface workers were outside the verification.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
