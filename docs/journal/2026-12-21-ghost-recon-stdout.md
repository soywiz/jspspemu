# Ghost Recon Predator and guest console output

## Problem

The European release (ULES01350) kept generating pairs of browser warnings during startup, video, menus, save dialogs and gameplay. A 5.1 second sample of the first mission produced 926 messages on standard output. The guest reported failing to acquire a mutex with `0x80020064` and trying to release an unlocked one with `0x800201c5`.

## Investigation

The warning looked like a stuck task, but the game reached its title screen after the localized intro. Both PPSSPP (`cde820ca`, `Core/HLE/sceKernel.cpp`, NID `0xB011B11F`) and Jpcsp (`00ac4d6d`, `ThreadManForUser.java`) disallow this blocking call in interrupts. Returning success would change synchronization. The console flood came from treating every guest print as an emulator warning.

## Change

Keep guest stdout in debug logs and skip decoding it when debug is disabled and there are no output listeners. Preserve pointer validation, the syscall result, output subscribers and warnings from stderr.

## Verification

The new regression test first reported two warnings for two standard output writes. It now verifies a quiet default, the received bytes, a bad pointer and a visible stderr warning. The build, 471 unit cases, two player checks and 14 PSP I/O tests passed.

In Chrome I canceled loading from an empty Memory Stick directory, created and saved a profile, chose the single-player campaign and deployed on Easy. Slot 2 restores beside the helicopter. Holding forward produced 158 presentations in about 5.1 seconds at 4× both before and after the change. The second run produced zero guest stdout warnings. This fixes console overhead without a measurable FPS gain here. I have not tested co-op or the rest of the campaign.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
