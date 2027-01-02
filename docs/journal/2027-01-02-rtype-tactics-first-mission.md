# Boot R-Type Tactics and reach its first tactical turn in Chrome

## Walkthrough

Booted the local European release (`ULES01121`) on `6bb536de` in a fresh Chrome context with dedicated Wasm, separate GE and CPU workers, 4× Apple WebGPU and xBRZ. Closed the empty savedata prompt, created a commander with the default name, selected the initiation mission, deployed the Jormungandr and opened its movement overlay on the first turn. The board and UI rendered throughout the sampled actions.

The 300-VBlank action window from VBlank 6,125 took 5.007 seconds and presented 150 images. Its longest VBlank interval was 19.23 ms. A warm restore on the running mission executable reached the same checkpoint and presented 149 images over 5.006 seconds. The game advanced at approximately 60 guest VBlanks per second and presented approximately 30 game images per second in both samples. No JavaScript dynarec compilations or Wasm failures were recorded. No library files were moved.

## Snapshot reproduction

The local first-turn checkpoint works after the mission executable is loaded. On a fresh launch, restoring it at VBlank 5 returns `Invalid or incompatible save state`. The launcher's executable fingerprint ends in `efff9a5`, whereas the state file belongs to the game executable with fingerprint ending in `2da8810`. Both use the same disc ID. The restore guard rejects the mismatch before applying state. The portable export and settings restart already reject captures after an executable replacement. This is a distinct snapshot compatibility limitation, separate from the observed gameplay timing.

A fresh context that waited for the normal executable change successfully restored VBlank 6,125. The next 360 guest VBlanks presented 167 images. After the first 60 VBlanks, the game sustained 29.97 FPS and 59.94 guest VBlanks per second. The longest VBlank interval was 78.65 ms. An initial harness wait at VBlank 5 produced the mismatched executable again. A timed step spanning `LoadExec` was still subscribed to the previous display instance and timed out. Its subsequent restore was busy at a later point in the launch. Explicitly sampling the active executable before import verified the successful retry.

A follow-up records the [console export and restore fix](2027-01-02-disc-snapshot-after-loadexec.md).

## Execution metadata

- Date: 2027-01-02 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
