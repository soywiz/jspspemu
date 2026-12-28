# Media Engine wrapper power and memory exports

## Change

- Exported the `B37562AA` AVC power NID through `sceMePower_driver` and the firmware's `sceMeWrapper_driver`. Both use the existing register, reset, and mailbox behavior. The wrapper also re-exports the three existing Media Engine allocators and shares their heap.
- The `me_wrapper.prx` export table confirms both power libraries and the wrapper allocation NIDs. The pinned references also list a `sceMePower` row without the driver suffix. That row remains pending as a library naming difference.

## Verification

- Both guest engines originally failed at the missing `B37562AA` import. They now pass checks for the AVC power bit, reset bit, and boot mailbox, and exercise allocation, release, and address reuse across the two memory libraries. An initial assertion checked `v0` after a void import. Observing address reuse verifies the actual free operation.
- Build, 879 unit tests, and 12 local server tests passed. Four PSP fixtures passed on the JIT and two passed on the interpreter. The pinned inventory fell from 547 to 546 unresolved candidates.
- After incorporating the concurrent WebGPU uniform change, the build, 880 unit tests, and 12 server tests passed. The JIT passed three Media Engine fixtures and `gpu/exact/lighting`. Both Media Engine fixtures passed on the interpreter.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
