# Kernel LoadExec file and exit exports

## Change

- Implemented the VSH Memory Stick and disc file entry points (0x28D0D249, 0xD940C83C, 0xD8320A28 and 0xF9CFCF2F) through the existing executable replacement path. It copies guest launch arguments before resetting RAM and accepts valid kernel address aliases from kernel threads.
- Implemented the eight pinned VSH exit NID variants with the current game's normal exit path. Kernel aliases resolve within `LoadExecForKernel`. The library also re-exports the existing shared functions, preserving callback registration state and compatibility with previously resolved imports.

## Verification

- Both guest engines originally failed at the missing imports. They now pass checks for absent files, malformed argument pointers, library resolution, and a real executable replacement. The replacement ran the pinned `simple.prx` PSP fixture, received the exact launch argument bytes, and printed its expected message. The exit regression exercises a historical firmware alias through the normal exit promise.
- Build, 855 Node tests, and 12 local server tests passed. `modules/loadexec/loader` and `threads/callbacks/exit` both passed on the JIT and on the interpreter. The pinned audit reports 634 unresolved candidates, down 12.
- The tests exercise the supported PSP game runtime. The references route the PS1-specific VSH exports through partial or stub paths, and they remain unresolved here. The exact VSH firmware reboot arguments were outside the exercise.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
