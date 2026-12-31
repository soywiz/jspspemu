# Isolate thread termination scheduling from display interrupts

## Investigation

The full local Wasm integration run reported that the waiter in `threads/threads/termsuspended` woke immediately after a lower-priority thread was started. The PSP capture shows the waiter running later, when the caller blocks on its explicit delay. Earlier runs had reported the same intermittent mismatch on unchanged builds.

An isolated runner placed one VBlank during the second lower-priority start. With Wasm the start began at guest time 33,326.26 µs, VBlank dispatched at 33,339.78 µs, and the waiter ran at 33,402.78 µs before the original caller resumed. The interpreter showed the same order. Both runs reproduced the original mismatch on line 28 exactly. With no display interrupt, both matched the whole PSP capture. Offsetting the initial VBlank phase alone did not reproduce the failure reliably because earlier waits moved the start point.

## Change and verification

Run this fixture with the display clock unregistered, as the existing `terminate` and `preemptuser` fixtures do. The fixture measures syscall wake order without an unrelated preemption. Regular game execution, the golden output, and the separate VBlank scheduling cases retain their existing paths.

Type checking passed. Six selected PSP cases passed on each of Wasm, the interpreter and the JavaScript dynarec. The cases covered `termsuspended`, `terminate`, `suspend`, `preemptuser`, `preemptsyscall`, and `vblankwake` with the display still active for the last case.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
