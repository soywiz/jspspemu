# Restore disc snapshots after the matching LoadExec

## Problem

R-Type Tactics starts one PSP executable and replaces it before gameplay. Its first-turn snapshot belongs to the replacement. Requesting the snapshot from a fresh Chrome launch failed because the launcher was still active. The console export also shared the settings-restart check and rejected a capture after an executable replacement.

## Change

When a portable snapshot names a different executable on the same mounted disc, the running launcher can finish booting and perform its own `LoadExec`. The restore waits for the recorded path and exact executable identity. It leaves the existing state decoder and game identity checks in place. Ejecting or replacing the disc, stopping the game, or timing out cancels the queued request. A request made while paused restores that pause state after it finishes.

The console can export the current executable's state. Changing execution settings continues to use the restart check because a fresh launch may need player input before it reaches a replacement executable. The state payload and metadata format are unchanged. The core reuses the parsed header during file preparation and decoding so the wait does not add another parse to a same-executable restore.

## Investigation

Two prototypes awaited the restore inside `LoadExec`. Holding the PSP scheduler paused and allowing it to run both timed out in Chrome. The guest syscall's native promise still counted as pending host work while the restore was waiting for a quiet state boundary. The published path lets the syscall complete before the restore reaches that boundary. The unit regression wraps the test `LoadExec` promise the same way guest syscalls do.

## Verification

- The old core rejected the user's previously saved first-turn state from the launcher. Using the normal console API in a fresh Chrome profile, the new build accepted the request at VBlank 6, waited 2.51 seconds for the normal executable transition, and restored VBlank 6,125. At 4× with dedicated Wasm, the next 360 guest VBlanks presented 179 images. The warm cadence was 29.97 FPS, the longest guest VBlank interval was 83.51 ms, and the engine compiled zero JavaScript dynarec regions and reported zero Wasm failures.
- The console exported the replacement executable's 25,113,988-byte snapshot. Its header contained no Wasm precompilation metadata. The regression checks cancellation on disc ejection, the exact restored RAM value and pause state, and the settings-restart guard.
- The build, 1,834 unit tests and 15 server tests passed. Five PSP fixtures passed with each of Wasm and the interpreter. They cover LoadExec, UMD I/O and callbacks, scheduling, and savedata initialization. The first server test run was denied permission to bind loopback. The first isolated integration bundle could not resolve the project's `ws` dependency. Rerunning the server checks with loopback access and placing the integration bundle under the project's dependency cache resolved both test environment issues.

## Execution metadata

- Date: 2027-01-02 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
