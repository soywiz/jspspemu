# Verify the second disc of Final Fantasy Type-0 on Wasm

## Reproduction

Booted the local Japanese v1.01 disc 2 CHD, `NPJH50444`, from blank isolated Memory Sticks. Used Wasm with the dedicated compiler worker, 4× Apple WebGPU and xBRZ in headless Playwright WebKit and Chrome on the same Mac. The early test paused once the player reported the loaded title and then replayed the same guest input schedule. All runs used local storage without Dropbox.

## Results

| Engine and CPU/GE layout | Player reports loaded title | Presented FPS over the following 240 VBlanks | Guest VBlanks per second in that window |
| --- | ---: | ---: | ---: |
| WebKit, separate workers | 1.22 s | 29.98 | 59.96 |
| WebKit, shared worker | 1.19 s | 29.97 | 59.93 |

The table uses the last 240 VBlanks of the matched startup run, at the autosave notice screen. Its 120 presentations in both layouts show that a rate near 30 FPS there is compatible with full guest speed. The player loaded-title timestamp precedes the in-game title screen.

Continued in Automatic mode in both browsers. The game created its system data and showed the Disc 2 title screen. Opening the savedata browser with a blank campaign produced the expected empty list. Automatic mode selected separate workers on both engines. The first uninstrumented full route in each had a long interval during the transition from saving system data to showing the title. WebKit recorded 175.28 ms near guest VBlank 1659 and Chrome recorded 177.07 ms near VBlank 1660. The traced WebKit repeat did not reproduce that spike. Its longest interval during the same 520-VBlank stage was 29.58 ms. In that stage, the longest observed individual Wasm emission request took 5.28 ms and the longest compilation completion took 9.76 ms. The trace did see a burst of Wasm requests around the transition, after the current 240-VBlank boot profile window has ended. The runs do not establish the cause of the one-off interval.

Both engines used Wasm throughout the measured routes. They recorded zero JavaScript dynarec compilations and zero Wasm failures. There is no layout change on the evidence from the startup screens. All six available Type-0 portable checkpoint headers identified disc 1. The second disc's campaign performance and the physical Safari application remain unverified.

## Continue the campaign from disc 1

Restored the disc 1 combat checkpoint in WebKit at guest VBlank 7268 with the shared CPU/GE worker selected automatically. Used normal inputs to proceed through the combat tutorial and reach the energy wall at the elevator plaza gate. The first restore peaked at 222.38 ms. The next 1,720 played VBlanks advanced at about 59.9 VBlanks per second. The longest interval in those windows was 30.56 ms. Captured a new local checkpoint at VBlank 9245 to continue toward the disc change.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
