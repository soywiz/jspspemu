# Measure GE status polling during Driver 76 gameplay

## Investigation

The opening-street collision save in Driver 76 (Europe, ULES00740) yielded about 49 FPS at 4× after warmup. A probe of the GE command fetcher counted 12.7 million main-RAM reads and 2.1 million VRAM reads over 141 frames. An experimental direct RAM fetch used the coherent-memory guard so the PSP cache and VRAM paths were preserved. In the repeated restore benchmark the warmed-up control reached 36.2 FPS and the prototype reached 35.4 and 36.1 FPS. The direct fetch was discarded.

The worker command trace found 5,765 list-status peeks and 140 list enqueues over 140 guest vblanks. The CPU worker spent 1,946 ms of a 3,872 ms sample waiting for the synchronous peeks, about 13.9 ms per guest vblank. Most polls were sent while the GE was processing the same list. A shared status path needs to preserve list reuse, pending CPU VRAM writes, invalid IDs, FINISH callbacks and stall transitions before it can replace these round trips.

## Verification

Replayed slot 4 in isolated Chrome at 4× with xBRZ and acceleration input. The first run after changing the local test bundle needed a fresh launch. The render scale and restored state remained intact in the warmed-up samples. Driver 76 stays in `5. slow`.

## Execution metadata

- Date — 2026-12-27
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
