# Interface network semaphores

## Problem

Ridge Racer's bundled network library imports three semaphore operations from `sceNetIfhandle_lib`. Those imports did not resolve in JSPspEmu. Jpcsp lists all three as placeholders and groups them under its Java class name.

## Change

Implement poll (`0x2162EE67`), signal (`0x30602CE9`), and wait (`0xD5DA7B3C`) in `sceNetIfhandle_driver` and export the same operations through `sceNetIfhandle_lib`. Both libraries use the kernel's existing semaphore objects, scheduler, and timeout path. The wait wrapper rejects kernel addresses from user mode with `0x80410003`, matching the original wrapper.

## Investigation notes

The European Ridge Racer disc contains both the caller, `pspnet.prx`, and the implementation, `ifhandle.prx`. Using the normal module loader made it possible to compare the original exports directly with the HLE imports. The native wrappers call the ordinary kernel semaphore exports. Poll and signal forward the UID and count directly, while wait checks the timeout pointer before forwarding it. Both native library names export all three NIDs.

## Verification

- The new guest regression first failed with an unresolved import on JavaScript JIT, interpreter, and Wasm. It passed on all three after the change, including the wake of a separate guest thread blocked with a timeout.
- The original Ridge Racer `pspnet.prx` import stubs produced the same nine results as both original `ifhandle.prx` export libraries on all three engines. The comparison covered a successful wait, an empty poll, signal overflow, bad count and UID, and a disallowed user timeout pointer. A full race and timing on physical hardware remain unverified.
- Build and unit suites passed. The captured PSP semaphore poll, signal, and wait cases, offline Inet, and two-console Ad Hoc passed on all three engines.
- The audit against PPSSPP `29f0a23` and Jpcsp `00ac4d6` still reports 558 pending pairs and zero missing registrations. These six working exports were previously outside that count because the reference's three Java methods are explicitly unimplemented.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
