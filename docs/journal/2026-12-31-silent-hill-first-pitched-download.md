# Stage the first pitched GE download before the render barrier

## Investigation

The Silent Hill Shattered Memories (ULES01352) street save sends a pitched RGB565 copy to guest RAM each frame. The GE knows the source and destination at TRXKICK before it submits the draws that produce the copy. The renderer previously started staging after seeing two copies. In the first two copies of a Chromium trace, the synchronous canvas reads took 2.2 and 54.1 ms. An earlier 68.6 ms canvas read belonged to a different render target and happened before those transfers.

One fresh Chromium run had a 1.49 s interval before the third vblank. Follow-up traces produced 138–142 ms cold peaks. Delaying the optional linear-mesh pipelines until 12 presentations or disabling them altogether gave the same range. The cause of the initial outlier remains unverified. A shader experiment replaced normalized texel rounding with a fused multiply-add and integer conversion. All 42,408 isolated sampler pixels matched on both engines. In WebKit its warm 4× turbo passes improved by less than one FPS and its first launch had a 1.24 s interval. That shader stayed experimental.

## Change

Pass the validated pitched-transfer bounds to the renderer before the GE submits its render barrier. This lets the existing RGB565 staging buffer map the exact producer on the first transfer. The list still waits for the required bytes before publishing the RAM copy. The current frame, source layout and pending-write ownership constrain reuse. The history-based path still covers copies whose producing draw was already submitted, and unmatched transfers still resolve the source through the existing VRAM path.

## Measurements

In the first 450 ms of the traced replays, both headless browsers went from four synchronous region downloads to two. The removed reads were the first two copies from the pitched target. Chromium no longer spent the measured 54.1 ms inside the second synchronous canvas read. The map still waited for GPU work, and the longest cold interval in the matched trace stayed around 141 ms. In WebKit the corresponding cold peak stayed near 112–114 ms. The two remaining reads were from other targets.

Replayed 300 guest vblanks at 4× with xBRZ, dedicated CPU, compiler and GE workers, DPR 1 and presentation filters off. The candidate changed only the GE worker bundle. Every replay presented 297 images. All eight warm capture pairs and three of the four cold pairs matched over the 1080 × 550 game crop. One cold WebKit control differed from the other control and both candidates by 417,862 pixels. The replays generated zero JavaScript dynarec compilations and reported zero Wasm failures.

| Browser and run | Cold FPS, control / change | Warm FPS, control / change |
| --- | ---: | ---: |
| WebKit | 54.98–55.50 / 54.78–55.13 | 58.65–59.05 / 58.57–58.95 |
| Chromium | 57.03–57.05 / 57.08–57.09 | 59.44–59.46 / 59.45 |

## Verification

The GE list regression checks the order of preparation, submission, and the RAM write. The WebGPU regression checks the new first-transfer path and the existing predicted path, including exact RGB565 words, untouched row padding and invalidation after a new source write. Disabling first-transfer preparation failed the new map assertion while the predicted path still passed. The build, 1,820 unit cases, 15 serving checks and 41 standalone framebuffer tests passed. Six PSP hardware fixtures covering transfer bounds, mirrors, overlap, render-target copy, depalettization and RGB565 passed on both Wasm and the interpreter. The first invocation of the standalone comparison used a reserved shell variable. Renaming it let both variants run.

A WipEout Pure grid replay at 4× and native texture size presented 176 images in 180 vblanks across both engines and builds. Warm WebKit measured 47.86 FPS on the reference and 48.33 on the candidate. Warm Chromium measured 55.96 FPS on the reference and 55.59–55.69 on the candidate. One Chromium candidate peaked at 751 ms on cold restore. The next fresh candidate and both fresh reference runs peaked at 164–165 ms. The candidate trace had zero requests for the new staging path. The first verification server lacked worker names. Repeating the replay with the server that reports topology verified the separate workers.

The street remains short of consistently smooth cold playback and only one area was sampled. Installed Safari and the rest of the game remain open.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI Codex
- Exact model `Unavailable (not exposed by runtime)`
