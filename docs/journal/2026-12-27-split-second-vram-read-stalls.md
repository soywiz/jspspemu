# Prefetch small native framebuffer reads in Split/Second

## Change

When the CPU probes a small 16-bit render target, remember its address for a few presented frames. Copy the native words from later snapshots of that target into one of two staging buffers in the existing render submission. Start mapping after submission so the copy can progress while the guest runs. The CPU resolves the pending VRAM write from the staged bytes when available. The synchronous path remains available for an initial probe, a busy staging buffer or a failed map.

## Verification

An instrumented 8.5-second drive through Airport Terminal at 4× spent about 1.6 seconds in CPU requests to read VRAM. A second replay grouped the requests by address and matched each one to the pending GPU write. That replay presented 196 frames and spent 1.69 seconds of CPU-side wait time on 162 halfword reads at `0x041b6000` and `0x041b8000`. The two addresses accounted for nearly all CPU-side VRAM read wait time.

## Investigation notes

- Each halfword read intersected a pending 1,024-byte color write with a 128-byte row pitch. The graphics worker spent about 1.00 second resolving those writes through the synchronous download. The guest clock advanced 8.54 seconds while 8.55 seconds elapsed on the host.
- The existing color row probe applies to 32-bit snapshots. The small transfer prefetch applies to a different pending-write path. Neither handled these 16-bit reads. The pack pass already produces native 16-bit words for other GPU consumers, so a staging-buffer read can reuse those bytes.
- Starting an asynchronous map only when the CPU requested a halfword still waited for the preceding GPU work. An alternating comparison measured about 9.8–10.5 ms per read through the synchronous path and 10.7–10.9 ms per read when mapping on demand. The experiment ran only in the QA worker.
- An early-copy QA prototype presented 29.1 FPS in both enabled runs. The two disabled runs presented 22.6 and 25.0 FPS. The mean wait per read declined from 9.6–9.8 ms to 4.7–5.4 ms.
- Four eight-second runs of the revised renderer alternated staging off, on, on and off at 1920 × 1088. Presented FPS rose from 22.3–23.0 to 29.0–29.1. Mean CPU wait per halfword fell from 10.0–10.2 ms to 3.6–4.4 ms.
- A longer replay on the published code presented 1,300 frames in 48.18 seconds of measured driving. The first six windows of about six seconds each ran at 26.6–29.1 FPS. The final two ran at 24.7 and 22.1 FPS near the terminal fence on lap one. The guest advanced at wall-clock speed and the browser reported no runtime dialog.
- QA slot 2 captures this later stretch at guest time 200.834 seconds on the isolated browser origin `http://localhost:18757`. Reloading the slot returned to vblank 12,038. The original slot 1 remains available for the earlier checkpoint.
- An 8.52-second replay from slot 2 presented 179 images. It issued no halfword VRAM read requests. The CPU spent 22.5 milliseconds in all GE mailbox waits combined, including one 4 ms scanout read after restore. The later slowdown has a different cause from the early CPU read stalls.
- A separate renderer profile near the same checkpoint recorded about 978 draw batches per presented image, compared with about 670 in the earlier driving profile. Batch preparation and encoding accounted for 1.82 seconds of worker time in eight seconds. Texture binding accounted for 0.51 seconds inside those batches. The renderer performed no CPU-to-GPU framebuffer row uploads.
- The new regression checks a nonzero row offset, two distinct row colors and the final packed word. The old renderer fails because the second halfword read has no staged copy. The revised renderer supplies the native words and resolves the framebuffer without a second synchronous download. All 689 unit tests, 12 local server tests, 70 WebGPU edge tests, 33 restore tests, 9 depth tests and six PSP graphics autotests passed.
- Split/Second remains in the slow category. Profiling added CPU-worker timers, so the recorded timings describe this test run.

## Execution metadata

- Date 2026-12-27
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
