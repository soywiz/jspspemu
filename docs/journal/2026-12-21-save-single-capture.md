# Avoid a second RAM snapshot during persistent saves

## Problem

The CHD version of Project DIVA extend ran at 30 FPS, but the audio queue ran dry during a mid-song save. In Chrome at 4× the music channel filled all 750 callbacks over the preceding 16 s. Around the save it missed six callbacks and part of three more. Repeating from slot 2, the time from asking for a safe state boundary until releasing it was 131.77, 149.79 and 119.90 ms. This excludes the later IndexedDB write. Constructing the session-only fallback alone cost 46.48, 53.48 and 42.26 ms.

## Change

When the encoded state needs no open Memory Stick file, `src/emu/emulator.ts` keeps those exact bytes in the slot until the write commits. On a write error they remain available to the decoder in the same session. Games with open files keep the live fallback so a failed card does not need to reopen a file during recovery. Session-only launches and serialization failures retain the live object graph. The file format and slot names are unchanged.

## Verification

- A callback parameter probe in `test/saveStateTest.ts` counted two visits before the change. It now counts one. The test simulates a failed card write after RAM changes and reloads the same saved byte twice. A second test checks live file identity on a failed write and a callback the persistent encoder cannot handle.
- Repeating the three saves from slot 2 took 81.69, 77.90 and 67.84 ms. The median fell from 131.77 to 77.90 ms. All three still had at least one partially filled audio callback.
- Build, 514 unit tests and two server tests passed. All 33 selected PSP I/O and savedata cases passed.

## Limits

The optimization applies to launches with persistent state bindings. An active card file or an unsupported object still requires a separate snapshot. In-memory recovery from an encoded fallback relies on the same state decoder as a normal reload.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
