# Run Type-0's CPU and GE together in a WebKit worker

## Investigation

Replayed 257 vblanks of the first Type-0 disc 1 fight (NPJH50443) from guest vblank 7268 with the same card attacks, Apple WebGPU at 4× and xBRZ. The previously published mailbox polling change improved repeat throughput, but split-worker WebKit still advanced about 48–52 guest vblanks per second. A 140-vblank warm trace recorded about 46,000 stall updates and 1.16 seconds of draw waits. The sampled median ordered-message delivery took about 0.10 ms, while shared replies normally took less than 0.02 ms. Host and GE work overlap. Running both components on the main thread reached about 60 guest vblanks per second, with 29.16 presentations per second. Moving only WebGPU off the main thread also advanced the guest at nearly full speed but presented 11.10 images per second in the same window.

## Change

Allow the existing CPU worker to own the local GE and WebGPU driver. The page still owns controls, audio and dialogs. The Wasm compiler remains in its dedicated worker. Use the existing local GE path for register operations, draw lists, display changes and state capture. Graphics controls and their replies use the CPU worker in this mode. The game probe reports the disc ID from the same PARAM.SFO that already determines RAM size.

Select the shared worker automatically for NPJH50443 on WebKit. Retain the split layout for other titles by default. `?ge=unified` and `?ge=split` select a layout for diagnosis. The existing worker-disabled preference and renderer-only mode still work.

## Verification

Two alternating fresh WebKit pairs at 4× reached 23.75–25.66 presented FPS on the repeated split-worker run and 29.14–29.37 with the shared worker. The guest advanced at 59.90–59.91 vblanks per second with the shared worker. Its warm longest intervals were 25.92–30.60 ms against 46.42–51.68 ms. The first restore improved from 17.98–19.91 to 26.23–26.31 presented FPS. Its peak dropped from 311–315 ms to 237 ms. The final automatic run created one emulator worker, used Wasm and reached 28.92 warm presented FPS with the guest advancing at 59.95 vblanks per second. It presented 124 images in 257 vblanks. Chromium created separate workers and reached 29.61 warm FPS. All runs had zero JavaScript dynarec entries and zero Wasm failures.

Driver 76 reached 44.63 FPS with the shared worker and 60.35 with split workers. Its automatic run kept split workers and reached 60.71 warm FPS. Shin Budokai advanced at similar speeds with both layouts. WipEout Pure advanced guest vblanks more quickly in the shared-worker trial while recording fewer presentations. Those trials support a narrow automatic selection.

Saved Type-0 at guest vblank 7378 in the shared Wasm worker. Reloading in that worker or opening the same bytes in fresh WebKit contexts with split Wasm, shared JavaScript dynarec and the shared interpreter resumed at vblank 7378 and displayed new frames. The Cube sample opened through the local file picker, drew 87 frames across 90 guest vblanks and stopped advancing when paused. The test harness wrote checkpoints to its local server.

The build succeeded. All 1774 unit tests and 14 browser-server tests passed. The GE queue, signal callbacks, display list, primitive and thread scheduling integration tests passed with Wasm and the interpreter. An earlier full Wasm run at 711da0b4 passed 833 of 834 PSP integration tests with a timing difference in `threads/scheduling/scheduling`. That test passed twice by itself on the same revision. The full integration suite was not repeated for this worker change.

Disc 1's cold hitch remains visible. A longer campaign route, disc 2 and installed Safari remain open.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
