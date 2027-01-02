# Midnight Club L.A. Remix race pacing in Chrome

## Reproduction

Booted the local European disc `ULES01144` on `2d69285b` in desktop Chrome. Used WebGPU with separate CPU, GE and Wasm compiler workers and xBRZ texture scaling. Created an isolated session without a saved profile, drove the Golf GTI in Arcade free mode, and started a four-car Los Angeles Quick Race. A live 600-VBlank drive at 4× presented 568 frames in 10.010 seconds in free mode and 504 in 10.016 seconds in the race. The longest VBlank intervals were 28 ms and 77 ms. Both drove from the ordinary game menus without restoring a snapshot.

## Findings

- Fresh demand-compiled restores of the free-drive checkpoint measured 45.30 presented FPS at 4× and 56.20 at 1×. The 4× run's first three one-second windows presented 2, 23 and 28 frames. Its six final windows presented 53–60 frames apiece. Both scales kept the guest near 59 VBlanks/s. The two replays diverged visually, so these captures do not establish that the same road section became faster at 1×.
- The race trace counted 429 GE enqueues and 429 display-address writes, resulting in 428 presentations at 42.00 FPS at 4×. The 1× trace counted 446 enqueues and 446 writes, resulting in 445 presentations at 43.66 FPS. The profiler reduced presentation rates relative to live driving. It still shows close to one presented game frame per enqueue. The guest advanced at 58.87 VBlanks/s in both traces.
- Excluding the first second, the median time from receipt of a GE enqueue to receipt of the corresponding draw-sync request was 13.06 ms at 4× and 12.67 ms at 1×. The median time awaiting a draw-sync reply after it reached the renderer was 0.2–0.3 ms per full window. The CPU waited about 570 ms across roughly 230–260 requests for VRAM halfwords over the final nine seconds. These timings describe the traced host path. They do not prove which guest work decides whether the next VBlank gets an enqueue.

## Trials

- Retrying a skipped scanout after a successful asynchronous VBlank draw sync and an idle GE produced 136 late presentation attempts in the race. Almost all found no newly dirty display image. The trace went from 406 to 414 presentations in the race and from 498 to 533 in a free-mode pair. The race remained below the target, and the free-mode pair alone cannot establish that the extra attempts consistently deliver that gain.
- A scratch readback for the predicted rows transferred about 50 KiB for the common case, compared with 272 KiB for the full-depth control. Alternated both versions for 360 guest VBlanks in the race. Whole-replay rates were 40.24–40.60 FPS in the controls and 40.57–40.61 FPS for the smaller reads. Access waits were 395–403 ms and 385–401 ms respectively. The smaller transfer did not reduce the wait reproducibly.
- Ran a separate 600-VBlank comparison without the profiling hooks. Both Wasm controls measured 47.02–47.12 FPS cold and 50.08–50.18 FPS on an immediate same-context repeat. The JavaScript dynarec measured 42.45 FPS cold and 47.49 FPS on its immediate repeat. Cold VBlank peaks were 143–144 ms for Wasm and 763 ms for JavaScript. Wasm reported zero JavaScript compilations or Wasm failures in both controls. Removing the per-presentation WebGPU fence trigger while keeping the submission-count and upload limits measured 46.33 FPS cold and 49.28 FPS on repeat. The production renderer keeps its original fence policy.

## Visual follow-up

The production player screenshot API captured the bright or colored border in the raw canvas, before browser scaling. In the profile menu at 4×, the average absolute channel difference from the first row to the second was about 15.5 levels, and from the second to the third it was about 11.6 with either xBRZ or native textures. Rows two and three were identical. At 1×, the first-row difference was 4.4 levels with either setting. The local PPSSPP software launch did not reach a reference capture and its temporary process was closed. A [separate renderer correction](2027-01-02-midnight-club-la-display-copy-edges.md) removed the border in Chrome.

## Execution metadata

- Date — 2027-01-02
- Provider — OpenAI Codex
- Model — Unavailable (not exposed by runtime)
