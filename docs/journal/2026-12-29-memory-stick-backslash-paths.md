# Resolve PSP Memory Stick paths with backslash separators

## Problem

EyePet Adventures installed its archive to `PSP/SAVEDATA/UCES01531GDATA/EYEPET.NOB`. Its subsequent open used `ms0:PSP\SAVEDATA\UCES01531GDATA\EYEPET.NOB`, which the VFS treated as one path component and rejected.

## Change

The file manager normalizes backslashes in Memory Stick paths before resolving their components. It resolves assigned aliases to their mounted backing device for this check and applies the same separator rule to guest paths relative to the thread's current directory. The scope follows the Memory Stick use here. PPSSPP's `MetaFileSystem.cpp` uses both separators and documents the Memory Stick-specific behavior.

## Verification

- The regression opens an installed file through `ms0:`, reads metadata through an assigned alias using mixed separators, and resolves a relative path with a parent component. Before the fix the first lookup returned file not found.
- The production build and the combined 1,331 unit and 12 local HTTP tests passed. Headless Chrome with the Apple WebGPU adapter and Wasm CPU backend reopened EyePet's installed archive through both the original backslash path and the game's later forward-slash path. The earlier build repeatedly failed the backslash lookup.

Physical camera validation and later gameplay remain open.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
