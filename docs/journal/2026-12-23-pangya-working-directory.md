# Pangya story loading and PSP working directories

## Problem

After a successful disc boot and profile creation, Story Mode remained at the prologue loading screen. The game presented 60 frames per second while repeating the same relative `sceIoOpen` more than 100 times a second.

## Investigation

The packed sound list itself requests `fly_pangya_pow`. The archive index contains a longer, differently named asset. A search of the disc and the guest string argument ruled out a truncated path in the HLE. The decisive difference was the branch at guest PC `0x08B0066C`. It exits the retry loop on `0x8002032C` (no current directory) but retries `0x80010002` (missing file). The loader had assigned every disc thread the virtual Memory Stick directory used for homebrew.

PPSSPP `ee224a78` checks the current thread in `Core/FileSystems/MetaFileSystem.cpp` before opening a relative path. Its `sceIo.cpp` delivers asynchronous failures on collection. Jpcsp `00ac4d6d` also distinguishes a bare missing name on disc in `IoFileMgrForUser.java`.

## Change

- Keep the fallback path for loading disc software separate from each thread's explicit working directory. Clear the latter on thread exit. Homebrew and PSPLink retain their launch paths.
- Resolve file and directory operations in the caller's context. Capture both successful resolutions and missing-directory results when submitting an asynchronous open. Preserve the usual descriptor and collection semantics.
- Correct the old virtual launch directory on disc state restore. Without this step, loading the original menu state reintroduced the hang even though cold launches worked.

## Verification

The cube ISO tests failed before each correction, first with file-not-found and later with the old launch path after restore. A first pass changing open and chdir alone broke three PSP cases involving stat, rename and directory enumeration. Applying the same resolution to those operations restored all 14 enabled PSP I/O tests. The build, 651 unit tests and 12 player/server tests passed.

In Chrome with WebGPU at 4×, the same saved Story Mode menu in slot 2 led to the following results after selecting Prologue and advancing dialogue. Fast-forward was off for both captures. The loading screen previously persisted indefinitely. The new build reached the first golf lesson. After the CPU demonstration, two L presses changed the club from 4I (160 yards) to 6I (140 yards) at 60 FPS over 3.3 seconds of normal play. Moved Pangya to `ingame`.

![Prologue stalled on the loading screen](images/2026-12-23-pangya-working-directory/before.png)
![The first golf lesson after the same prologue](images/2026-12-23-pangya-working-directory/after.png)

## Remaining risks

Later lessons, multiplayer and audio completeness remain unverified. The no-directory check targets disc launches. Titles that depended on a different thread changing their working directory need retesting.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
