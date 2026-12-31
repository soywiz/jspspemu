# Reproduce Type-0 combat and isolate WebKit stall exchange

## Reproduction

Booted the local Japanese Final Fantasy Type-0 disc 1 CHD (NPJH50443) in a fresh headless WebKit context at 4× Apple WebGPU with xBRZ and dedicated CPU, GE and Wasm compiler workers. The browser test muted output and disabled display post-processing. Created game system data, started the campaign and reached the first controllable plaza. Saved local QA checkpoints before and during the first fight. The replay starts at guest vblank 7268 with Ace locked on to an enemy and repeats the same card attacks. The original slot 2 boss encounter from the earlier investigation is a different checkpoint.

## Browser and compiler measurements

| Engine and renderer | First restore FPS | Repeat FPS | First restore peak interval |
|---|---:|---:|---:|
| WebKit, 4×, Wasm, normal | 14.61 | 13.65 | 316.82 ms |
| WebKit, 4×, Wasm, turbo | 12.10 | 14.24 | 319.20 ms |
| WebKit, 2×, Wasm, turbo | 14.98 | 13.88 | 321.22 ms |
| Chromium, 4×, Wasm, normal | 27.58 | 29.62 | 295.34 ms |

Each of these windows advanced 257 guest vblanks and presented 127 images. A shorter 140-vblank warm comparison gave 15.11 FPS on WebKit JavaScript dynarec and 15.16 FPS on instrumented Wasm. The JavaScript first restore reached 10.43 FPS with a peak of 1,061 ms. All explicit Wasm passes recorded zero JavaScript dynarec entries and zero Wasm failures. Scale reduction and the choice of guest compiler did not explain the steady WebKit deficit in this scene.

Trained the existing Wasm resume profile and reopened clones of that closed local browser session. Reset only the Wasm profile database in the control clones. The two empty-profile reopens interpreted 765,271–784,044 instructions by vblank three and reached 357–364 ms peak intervals. The two trained reopens had 139 startup batches covering 3,308 regions, interpreted 25,222–28,962 instructions by vblank three, and reached 226–239 ms peak intervals. Loading before resumed playback took 88–90 ms with an empty profile and 107–117 ms with the trained profile. Total throughput still overlapped at about 12–13 FPS across the 140-vblank windows.

## GE investigation

One traced repeat spent 1.56 seconds awaiting 128 draw sync replies and at least 0.82 seconds in ordered stall commands that took one millisecond or more. A separately instrumented 140-vblank repeat issued 45,837 stall calls and spent 2.64 seconds in those calls. Sampled renderer work, including draw preparation and submission waits, was about 0.51 seconds inside the 4.49-second warm window. CPU and GE timings can overlap. A count-only variant also showed a large change in which transport was used. The cold pass sent about 8,300 ordered updates and the repeat about 1,000. The rest were mostly acknowledged through the shared offer.

Tested grouping textured triangles on WebKit by pulling indices in the vertex shader. The inspected WebKit adapter already exposed `primitive-index`, so the extra route never ran on this computer. Enlarging the GE decode poll from 8,192 to 32,768 iterations gave 13.46–26.02 FPS on repeat, compared with 13.15–25.22 FPS in nearby controls. Extending an ordered update burst from one to two milliseconds gave 23.35 FPS once. Waking the renderer after every ordered stall gave 17.14 FPS once. Using only the shared offer path gave 13.75 FPS. The results did not establish a repeatable improvement, so these changes stayed in diagnostic builds.

PPSSPP charges guest cycles before processing a stall update and describes a Type-0 timing issue in that syscall. The local Jpcsp copy updates the address under synchronization. The experiments here changed the host transport and left guest cycle accounting and syscall results in place. [PPSSPP GE syscall](https://github.com/hrydgard/ppsspp/blob/master/Core/HLE/sceGe.cpp) · [Jpcsp GE syscall](https://github.com/jpcsp/jpcsp/blob/master/src/jpcsp/HLE/modules/sceGe_user.java)

## Change

When WebKit accepts a stall address through the shared offer, poll for its acknowledgement up to 1,024 times and then block on the existing mailbox. The shorter poll reduces contention while the GE is decoding the command that must acknowledge the update. The 4,096-iteration bound stays in use for Chromium. Removing the spin entirely reached about 20.4 FPS on two short repeats. Extending it to 16,384 iterations dropped two repeats to 7.8–7.9 FPS.

## Verification

For two alternating pairs of 257-vblank WebKit replays, the 1,024-iteration trial raised repeated throughput from 14.02–14.54 to 22.78–23.84 FPS. The longest repeated interval fell from 80.88–81.40 to 48.78–56.24 ms. The two shorter 140-vblank pairs confirmed lower longest repeat intervals. A separate production-bundle replay reached 23.33 warm FPS with a peak warm interval of 53.12 ms. Its first restore reached 15.28 FPS with a 338 ms peak, overlapping the unmodified runs. Chromium reached 29.61 warm FPS with the production bundle and 29.62 in the earlier control. All compared passes presented 127 images and the Wasm counters recorded zero JavaScript dynarec entries and zero Wasm failures. Two Type-0 frame comparisons matched exactly. The other two differed at 4,877 of 529,200 pixels in the game crop.

In the 300-vblank WipEout Pure smoke comparison, warm WebKit throughput was 36.74 FPS in the control and 37.19 FPS with the trial. Both repeats were racing at the same timestamp and speed. The cold screenshots captured different gameplay times despite equal guest vblank windows, so the first-pass FPS comparison cannot establish a change in racing throughput.

The production bundle also completed a 420-vblank WipEout Pure replay at 36.91 warm FPS. In an alternating 360-vblank Driver 76 comparison, WebKit measured 59.15 and 59.96 warm FPS on control runs and 59.46 with the change. An earlier production run with the same input measured 54.79 warm FPS. All Driver 76 and WipEout Pure smoke checks used explicit Wasm and recorded zero JavaScript dynarec entries and zero Wasm failures.

The focused regression verifies that WebKit parks earlier on the same accepted stall and receives the acknowledgement without posting a second command. Chromium keeps the existing bound. This test failed on the control and all 296 focused GPU tests passed with the change. The production web build, 1,772 unit tests, 14 server checks, and six selected PSP integration cases in Wasm and the interpreter passed. Disc 1 remains in `5. slow`, and installed Safari and the second disc were outside this check.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
