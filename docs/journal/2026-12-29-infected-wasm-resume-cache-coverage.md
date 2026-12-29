# Keep Wasm regions discovered on repeated Infected restores

## Problem

The European Infected release (`ULES00338`) saved a new agent and loaded the opening street mission in an isolated Chromium profile. At 4× with WebGPU and the Wasm compiler worker, a fresh restore of a checkpoint at the start of the street had a 193 ms interval between its first two vblanks. Synchronous GE mailbox calls occupied less than 1 ms in that interval.

The first restore created a profile of 96 batches with 2,150 guest regions. Each subsequent fresh launch still requested about 175 further regions within the profile capture window. The existing write rule retained whichever capture contained more instruction words. A capture from a partially warmed launch naturally contains fewer words, so newly encountered regions were discarded at each launch.

## Change

Append compiler batches that cover new entries or different instruction words, retaining both earlier coverage and the original batch contents used to look up compiler artifacts. A batch that is already covered adds no entries. Apply the existing limits of 256 batches and 256 Ki words to the combined profile. Restore still validates the recorded instructions against the guest's current memory before installing code.

## Verification

Compared copies of the same isolated browser profile, resetting the browser and its workers before each replay of 120 guest vblanks. Compared the first two vblanks and counted distinct remaining PCs sent through region preparation. All samples presented 119 images with the compiler worker enabled and zero generated JavaScript regions.

| Path | Stored batches before restore | Entries still sent through region preparation in the first two vblanks | Longest vblank interval | Full replay |
| --- | ---: | ---: | ---: | ---: |
| Existing cache, three launches | 96 | 234–246 | 89.2–90.1 ms | 2,066–2,068 ms |
| Extended cache, first launch | 96 | 239 | 89.3 ms | 2,066 ms |
| Extended cache, two subsequent launches | 108 | 1 | 77.6–86.3 ms | 2,055–2,063 ms |

The first launch with the change retained 175 additional regions with 680 additional entry addresses. The next launches kept that coverage. Most of the remaining cold interval survived even after the misses dropped. The warm 300-vblank control presented about 60 FPS at normal speed and about 103 FPS in turbo. These results cover the opening street. Later missions, live audio and multiplayer remain unverified, and the ISO stays in `ingame`.

The storage regression initially found three retained batches where five were expected. It passes with the change and verifies that repeating the same capture does not grow the profile. It also checks that a batch containing different words at an existing address is retained for validation at restore.

The production web build, 1,463 unit tests, 14 local server tests and all 825 Wasm integration cases passed. A separate two-launch check of that bundle persisted 108 batches, read them back from storage, and reduced the distinct PCs sent through region preparation from 238 to one. Each run presented 119 images with zero generated JavaScript regions. The full integration suite was also running during that check, so its frame timings are excluded from the table.

After closing the tutorial card, the opening combat sample advanced 90 guest vblanks and displayed 89 images in 1.493 seconds (59.6 FPS), with an 18.1 ms 95th-percentile vblank interval. The test exercised movement and both weapons with active enemies.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
