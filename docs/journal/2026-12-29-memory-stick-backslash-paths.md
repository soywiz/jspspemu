# Resolve PSP Memory Stick paths with backslash separators

## Problem

EyePet Adventures installed its archive to `PSP/SAVEDATA/UCES01531GDATA/EYEPET.NOB`. Its subsequent open used `ms0:PSP\SAVEDATA\UCES01531GDATA\EYEPET.NOB`, which the VFS treated as one path component and rejected.

## Change

The file manager normalizes backslashes in Memory Stick paths before resolving their components. It resolves assigned aliases to their mounted backing device for this check and applies the same separator rule to guest paths relative to the thread's current directory. The scope follows the Memory Stick use here. PPSSPP's `MetaFileSystem.cpp` uses both separators and documents the Memory Stick-specific behavior.

## Verification

- The regression opens an installed file through `ms0:`, reads metadata through an assigned alias using mixed separators, and resolves a relative path with a parent component. Before the fix the first lookup returned file not found.
- The production build and the combined 1,331 unit and 12 local HTTP tests passed. Headless Chrome with the Apple WebGPU adapter and Wasm CPU backend reopened EyePet's installed archive through both the original backslash path and the game's later forward-slash path. The earlier build repeatedly failed the backslash lookup.

## EyePet Adventures retest

The European release (UCES01531) played the Spanish opening movie and advanced through the interactive tutorial at 29–30 FPS. Triangle advanced the dialogue. The PSP keyboard accepted a pet name, and the game advanced to the explorer badge photo step.

At that step the browser camera was connected and the guest polled USB state `0x222` (started, activated and connected). It still displayed the camera connection prompt and called no camera frame setup or read functions during the sampled interval. Reconnecting and pressing the shutter button produced zero frame requests. Earlier the PSP accessory status had reported the documented authentication error with the browser camera attached. The photo step and subsequent gameplay remain blocked.

The local ISO was moved from `0. no-boot` to `2. hangs-ingame`. The destination kept the same inode and 1,027,670,016-byte size. The published build opened the disc from that folder and restored the photo step in a new browser session.

The published build passed 1,343 unit tests and 12 local HTTP checks. The `io/cwd/cwd`, `io/file/file` and `video/mpeg/basic` integration fixtures passed with the Wasm backend.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
