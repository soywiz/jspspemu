# Retest the duplicate DJ Max Portable 2 image

## Problem

The Korean release (ULKS46116) appeared in both `@untested` and `ingame`. Its previous verification covered a short interval of four-button play. Sustained audio and a cold load of an in-game profile were still open.

## Verification

`cmp` confirmed that both 1,778,319,360-byte ISO files were identical. Booted the `@untested` copy in an isolated Chrome profile with the JavaScript dynarec, WebGPU at 4× and xBRZ textures. Created an English profile through the game's own save dialog. After reloading Chrome and opening the same ISO, the game read `PARAM.SFO` and `SD.BIN` from `PSP/SAVEDATA/ULKS46116` and returned to the mode selector without asking to register again.

The first four-button input sequence only matched the outside lanes. It still reached active play, with 742 frames presented in 13.009 seconds. The retry used the four controls displayed on the lanes and registered hits in Ladymade Star. Over 22.009 seconds it presented 1,226 frames (55.7 FPS) and advanced 1,317 guest vblanks (59.8 Hz). The two active Web Audio channels filled 863 and 1,030 callbacks. The first also had 166 short callbacks and two priming callbacks. The second had one short callback. These counts do not establish which channel carries the track or whether its gaps are audible. No emulator error dialog appeared during either sample.

The canonical image remains in `ingame`. Moved the identical copy to `ingame/.duplicates` and repeated the byte comparison at its new location. Finishing a song, verifying sustained audio and checking multiplayer remain open. No emulator code changed.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
