# Count HLE coverage by import library and NID

## Question

How many PSP APIs have no HLE entry, a partial implementation or a known error at cd24838d?

## Method and results

Started the emulator locally and enumerated the native dispatch tables created by [ModuleManager](../../src/hle/manager/module.ts). For each library and NID in the [name database](../../src/hle/pspmodules_database.ts), followed all six registered library aliases as the ELF loader does. Ignored four non-module exports (Event, Mode, State and parseIPv4). Counting decorators alone would miss aliases and methods shared across multiple NIDs.

| Scope | Count |
| --- | ---: |
| Named library and NID pairs in the database | 2,322 |
| Resolved directly | 756 |
| Resolved through an alias | 169 |
| Missing in HLE | 1,397 |
| Direct exports outside the name database | 158 |
| Total direct exports across 59 libraries | 914 |

The 1,397 absent entries include kernel and driver calls. Counting by NID alone hides missing libraries. The larger firmware 6.60 XML includes many unnamed internal functions and uses a different denominator. Out of 14 local browser logs with 61 distinct disc IDs, 165 of the 1,397 appeared in historical unresolved import warnings. A later guest module can supply those imports. Logs do not establish that the call ran.

## Manual review and limits

Reviewed constant results and explicit warnings in the runtime implementations. At least 38 direct exports have limitations. Two explicitly warn that implementation is absent (sceIoAssign and sceKernelFindModuleByUID), ten utility functions only handle inactive dialogs, four NP lifecycle functions do nothing, six power calls omit host effects, three registrations or writes ignore the value, ten return simulated hardware states, two thread queries omit preemption counts and sceIoCloseAsync lacks support for guest drivers.

Fixed device state can be a reasonable emulation choice. There is no complete count of faulty functions. An unconditional success return can be correct, for instance when the underlying filesystem already completed a synchronous operation. No correctness claim follows from the 876 other registered exports. This audit changed no runtime behavior.

## Prompts

> Cuantas APIs HLE faltan por implementar o estan parcialmente implementadas o se sabe que contienen errores?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
