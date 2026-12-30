# Prepare later Wasm regions after loading a save

## Investigation

Replayed the European WipEout Pure Vineta K FEISAR grid save at guest vblank 4,283. Each 270-vblank pass used the same acceleration input, dedicated CPU and GE workers, Wasm, 4× Apple WebGPU, xBRZ, and a device pixel ratio of 1. FSR, FXAA and frame generation were disabled. Headless WebKit and Chrome used fresh local browser profiles and separate processes for each reopening.

A probe sampled every 64th interpreted instruction by dispatch entry. Of 13,224 cold samples in one WebKit pass, 12,478 came from entries with pending Wasm compilations. The second vblank accounted for 415,275 interpreted instructions. The built-in startup profile covers that early work. A separate burst around vblank 126 stayed cold after reopening. The corresponding bursts used integer operations that were already supported by the Wasm emitter. A repeat in the same process, with installed Wasm code, interpreted 13,923 instructions over the full replay.

An initial experiment saved the first 64 compilation batches seen after vblank 32. It reopened with that profile intact and still interpreted roughly 305,000 instructions over vblanks 121–180. The queue filled before the peak. A targeted prototype starting at vblank 110 confirmed that the later groups could be prepared after reopening. It left fewer than 9,500 interpreted instructions in that window in two repetitions. The fixed offset was only used to isolate the cause.

## Change

Keep bounded local profiles for three intervals between vblanks 32 and 240 after a numbered savestate restore. Retain an interval when at least 192 requested regions were captured. On another restore, start offering its batches to the existing compiler worker up to 24 vblanks before the interval, at a maximum of eight batches per vblank. The existing installation path checks each region against restored guest RAM. Replacing the slot deletes the startup profile and all its follow-up profiles together. The profile follows the existing eight-slot eviction rule and stays in the browser’s local IndexedDB cache.

## Verification

The published `e9b44f0f` control on three WebKit reopenings interpreted 294,014–304,972 guest instructions over vblanks 121–180. The candidate interpreted 21,933–22,208. The longest interval in that segment fell from 60.9–74.1 ms to 37.3–38.4 ms. The full route ran at 29.8–32.0 FPS in the control and 29.6–32.5 FPS in the candidate. Full-route longest intervals overlapped. On first restore with empty profiles, the control reached 31.4 FPS with a 218.9 ms peak and the candidate reached 29.3 FPS with a 216.1 ms peak. This first-restore sample includes run-to-run variation and gives no first-restore speedup. All runs reported zero generated JavaScript regions and zero Wasm failures.

In Chrome, two reopenings cut interpreted instructions in the same interval from 172,784–177,425 to 17,009–18,647, and the interval peak from 44.3–47.4 ms to 31.6–31.7 ms. Full-route presentation held at roughly 43 FPS across both builds, with zero generated JavaScript regions and zero Wasm failures.

The regression failed with the follow-up capture disabled. It covers a filled early interval, later capture, bounded submissions, cancellation and removal when overwriting the slot. The production build, 1,590 unit tests, 14 local server tests and Wasm shard 1 of 6 with 245 integration checks passed. The instruction cache, VFPU prefix branch and multiple-vblank tests also passed with the interpreter. Sustained full speed at 4× and validation in installed Safari remain open.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
