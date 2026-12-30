# Limit the browser idle pause after a busy PSP loading burst

## Investigation

The [Juiced 2 boot profile](2026-12-30-wasm-executable-boot-profiles.md) removed most fallback execution on reopening, while later intervals still reached about 115 ms. A WebKit trace over the first 360 guest vblanks measured 100–105 ms requested by the browser idle scheduler during those intervals. The callbacks arrived after 102–107 ms and the guest deadlines were zero to five milliseconds away when armed. Several of the intervals executed fewer than 120 interpreted instructions. The trace showed no overlapping MPEG decode or long GE wait for those pauses. The CPU had run ahead during loading, then the scheduler waited for up to 100 ms of accumulated host clock lead before applying the normal PSP timer delay.

## Change

Keep at most 16 ms of browser catch-up before the next guest timer, preserving shorter leads, overdue-host recovery, the original guest deadline and its remaining delay. The 8 ms trial also removed the long idle pauses. The 16 ms limit preserves a lead that fits within a normal display interval, including the 12 ms case already covered by the clock tests. Both the unthrottled and headless scheduler use their existing paths.

## Verification

The deterministic clock regression first failed with a requested 110 ms delay where the new limit expects 26 ms. It still verifies that two callbacks run at their exact original guest timestamps, with five milliseconds between the deadlines. It also checks that the emulated clock has not advanced during the retained host lead. All 32 focused display and clock tests passed. The production web build passed.

Paired disc boots used 4× WebGPU, xBRZ, dedicated Wasm, muted audio and local images. Each repeat restarted the browser with the same temporary profile, including its local boot profile.

| Game and engine | 100 ms limit, peak on reopening | 16 ms limit, peak on reopening |
| --- | ---: | ---: |
| Juiced 2, WebKit | 112.1–116.4 ms | 46.7–47.5 ms |
| Juiced 2, Chromium | 117.1 ms | 34.8 ms |
| Prince of Persia Revelations, WebKit | 117.3 ms | 39.9 ms |

The first cold Juiced 2 boot in WebKit still had a 171.3 ms interval while the freshly opened game compiled code. The final replay's longest interval from vblank 64 onward dropped from 112.1–116.4 ms to 33.8 ms. The Chromium repeat took 4.81 seconds instead of 5.25 for the same 360 guest vblanks and presented 317 frames instead of 316. The Prince of Persia measurement covers its first 360 guest vblanks with only two presentations. It verifies startup timing before the intro. All compared replays reported zero generated JavaScript regions and zero Wasm failures.

A 4× replay of the playable Juiced 2 race in WebKit presented 239 frames over 240 guest vblanks in each run. The warm replay changed from 44.76 to 45.99 FPS, with a peak of 48.12 ms before and 40.34 ms after. The first-pass race screenshots matched pixel for pixel in the compared game region. One pair measures the same playable route and gives no sustained 60 FPS result. As a pacing check, the last 240 guest vblanks of two 480-vblank European Puyo Pop Fever boot replays presented at 59.80–60.07 FPS with the old cap and 59.77–59.98 FPS with the new cap. Standalone Safari was outside this verification.

Both automated runs passed 1,714 unit tests and 14 server checks. The seven PSP fixtures for display waits, thread wakeups, audio output and MPEG playback passed with Wasm and the interpreter.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
