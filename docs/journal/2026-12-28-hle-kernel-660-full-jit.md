# Run the full JIT suite at the kernel module checkpoint

## Verification

- Tested the published `4141836c` tree from a clean Git archive with pinned fixture submodules `cb26062` and `52b1ebc`. The six Deno 2.9.9 and WebGPU shards passed 241/241, 113/114, 114/114, 113/113, 113/113, and 113/113, for 807/808 overall.
- The only difference was `threads/scheduling/callcosts`, at the second mono ATRAC decode on line 18. Both the capture and actual output report approximately 700 microseconds and a successful decode. The lower-priority thread received 50–90% of the CPU window against the expected greater than 90%. The focused repeat on the same clean archive reproduced the difference. Earlier checkpoints also recorded this scheduling difference. [Earlier KUBridge run](2026-12-28-hle-kubridge-full-jit.md)
- The checkpoint added kernel module aliases. Its build, 958 unit tests, 12 server tests and three focused PSP captures on each engine are recorded separately. [Kernel module checkpoint](2026-12-28-hle-kernel-module660.md)

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
