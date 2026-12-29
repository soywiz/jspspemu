# Prioritize pending HLE with retail startup traces

## Verification

The regular Node emulator loader started local copies of WipEout Pure, Valkyria Chronicles II, Puyo Puyo 7, Jeanne d'Arc, Mercury Meltdown and Twisted Metal: Head-On. A temporary observer annotated each import resolution and syscall with the matching library and NID from `docs/hle-unimplemented.tsv`. Each title ran for 3.2 host seconds after loading. The observer recorded import names and call counts and left syscall implementations untouched.

- `scePowerRegisterCallback` ran in five titles. Valkyria Chronicles II registered twice. `sceKernelRegisterSubIntrHandler` ran in Jeanne d'Arc and Valkyria Chronicles II. These are partial functions exercised during early game startup.
- Mercury Meltdown, Puyo Puyo 7, Twisted Metal: Head-On and WipEout Pure imported all four Game Sharing functions. Their startup traces did not enter the sharing menu. The import counts do not establish that the transfers or multiplayer work in those titles.
- The sampled startup calls did not reach an explicit unimplemented marker from the reviewed set. Four titles loaded optional Game Sharing paths, and WipEout Pure also loaded HTTP and HTTPS imports. Those code paths require separate reproduction before attributing any game behavior to a missing function.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
