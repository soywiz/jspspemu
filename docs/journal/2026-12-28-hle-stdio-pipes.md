# Standard output and error message pipes

## Change

- Implemented `sceKernelRegisterStdoutPipe` and `sceKernelRegisterStderrPipe` (0x432D8F5C and 0x6F797E03). Registered guest descriptors send binary writes to the selected message pipe. Writes larger than the pipe capacity continue as readers free space and return the final byte count. Negative IDs restore the emulator's normal standard output.
- Pipe writes use the existing message-pipe wait queues. Normal message-pipe calls keep their existing capacity checks, transfer rules and return values. Deleting a registered pipe makes subsequent redirected writes return the missing-pipe error.

## Verification

- Both guest engines originally failed at the missing registration import. Each now verifies both descriptors, embedded zero bytes, a waiting reader, a blocked writer, pipe deletion, and restoration of host stdout. The uOFW ttyproxy implementation specifies forwarding and chunking. The pinned Jpcsp implementation forwards stdout and PPSSPP leaves both functions as placeholders.
- Build, 869 Node tests, and 12 local server tests passed. Five PSP message-pipe and file I/O fixtures passed on the JIT and three passed on the interpreter. The standard-output-specific cases use synthetic guest data. The pinned audit reports 618 unresolved candidates.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
