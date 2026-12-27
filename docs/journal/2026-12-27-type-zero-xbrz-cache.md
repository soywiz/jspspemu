# Retain the 4× xBRZ working set across GE submissions

## Problem

Replaying the Type-0 disc 1 boss encounter from slot 2 dropped to 14–17 FPS at the start with 4× rendering and xBRZ texture scaling. Going to 1× or 2× raised the same intervals above 23 FPS. Keeping the framebuffer at 4× and disabling texture reconstruction raised them to 25–28 FPS.

## Investigation

The 96 MiB reconstruction cache was full almost immediately. Over the first 1.7 seconds it built roughly 4,000 GPU textures and evicted almost as many. A diagnostic run with reconstruction disabled still spent time on bicubic sampling. Holding the reconstruction algorithm and factor fixed while increasing the cache reduced the number of replacements by more than an order of magnitude over matched, warmed replays.

A follow-up replay temporarily retained texture resources through save-state restoration. The warmed runs were equally fast after releasing the resources again, so the existing restore behavior stays in place. The cold run also showed hundreds of reconstructions after source data updates while cache pressure was still low.

## Change

Allow the 4× texture reconstruction cache to grow on demand up to 192 MiB. This fits nine full 512² pages, each costing 20 MiB with the native texel rows. The 2× budget is 64 MiB. Eviction still protects textures in the current GE submission and retires older textures after submission.

## Verification

- The cache regression failed against the 96 MiB budget and passed against the new budget. It exercises reuse across submissions, refusal to evict a page in the current submission, later eviction and resource disposal.
- The web build, 786 unit tests, 12 server tests and three Deno WebGPU fixtures passed.
- In a nine-second replay of the built player, the warmed first intervals rose to 23.5 and 26.1 FPS, then typically ran at about 29–30 FPS with near-real-time guest speed. The cold replay still stalled briefly after restoring the state, and a later interval in that replay fell to 18.5 FPS as the cache filled. The larger cache reached its limit in longer replays, and disc 1 remains in `5. slow`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
