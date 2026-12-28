# Review duplicate interrupt library entries

## Findings

- The pinned PPSSPP table repeats fifteen thread, memory, CPU and exit operations under `InterruptManagerForKernel`. The PSP firmware catalog and the uOFW interrupt export table put these NIDs outside that library.
- Thirteen entries already resolve under `Kernel_Library`, and the two exit operations resolve under `LoadExecForUser`. The reference ledger now identifies the firmware libraries. No new import handlers or aliases were added.

## Verification

- The audit resolved all fifteen exact NIDs under their documented libraries and reported the fifteen PPSSPP duplicate rows as reviewed. `threads/lwmutex/try600`, `threads/tls/get`, and `modules/loadexec/loader` each passed on the JIT and interpreter.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
