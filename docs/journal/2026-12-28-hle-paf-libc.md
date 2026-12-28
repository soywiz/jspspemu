# PAF guest memory and libc exports

## Change

- Implemented all thirteen PAF imports with behavior in the pinned Jpcsp reference. PAF owns its low user-memory allocations and releases only returned block addresses. The copy, fill, compare, string, integer parser, and formatter aliases use the existing PSP libc routines.
- Jpcsp documents the two allocator argument lists and explicitly dispatches the remaining aliases to its Sysclib library. JSPspEmu maintains the same guest ABI, including `sprintf` varargs and the void free return.

## Verification

- Both guest engines originally failed at the missing aligned allocation import. The regression now executes all thirteen NIDs and checks alignment, block ownership and reuse, exact string padding, signed comparison, parser end pointer, and a 64-bit variadic format argument.
- Build, 896 unit tests, and 12 local server tests passed. The PSP `misc/libc` fixture passed on both the JIT and interpreter. The pinned inventory fell from 520 to 507 unresolved candidates.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
