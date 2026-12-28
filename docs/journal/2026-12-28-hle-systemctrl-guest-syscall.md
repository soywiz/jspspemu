# Call guest functions through SystemCtrl syscall numbers

## Changes

- `sctrlKernelQuerySystemCall` validates a word-aligned PSP function address and registers a callable syscall number. Repeated queries reuse the number, and the per-runtime limit is eight, matching PPSSPP. Executing the syscall carries the eight argument registers into the guest callback and returns both result registers to the original caller. The callback and its completion are serializable state callbacks. Dispatch from interrupt context requires a separate execution path. [PPSSPP SystemCtrl guest calls](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/SystemCtrl.cpp)

## Verification

- The guest regressions first failed on the missing query. They now execute a generated PSP syscall instruction through each CPU engine, verify argument and result registers, stable reuse, alignment errors, the eight-call limit, and the ordinary kernel syscall query on the resulting stub.
- The build, 982 unit tests, and 12 local server tests passed. `modules/unresolved/unresolved`, `threads/callbacks/nested`, and `intr/suspended` passed on both engines. The initial command selected the absent `threads/callbacks/basic` PRX. The final set uses the available nested callback capture.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
