# Measure Chains of Olympus menu and battle pacing in Safari

## Investigation

The first Attica battle showed about 29 FPS in installed Safari after the graphics worker fix. The game was restored from a test checkpoint in that browser at 4× and 1×. Both runs advanced 480 PSP vblanks and delivered exactly 208 images. Wall time was 8.15 seconds at 4× and 8.01 seconds at 1×. The synchronous GE mailbox wait fell from 660 to 215 ms. Both runs had zero new JavaScript regions and zero Wasm failures.

The 4× turbo run advanced the same number of guest vblanks in 1.03 seconds and displayed 14 images. Advancing guest time without pacing did not give the scene more completed images per wall second. The turbo sample starts from the same checkpoint but its guest rendering sequence can diverge from paced execution.

In Chrome 159 on the same machine, an independent startup reached the opening battle. The tutorial screen was observed at 58 FPS. After dismissing it, the battle displayed 234 images over 480 vblanks in 8.00 seconds with 4× and Wasm. Guest thread slices consumed 2.38 seconds of that run and GE submissions waited for GPU queue fences for 4.84 seconds. The waits and guest work may overlap across workers. The browser comparison uses independent game sessions.

## Menu

At around guest vblank 1170, Safari's dynamic shader displayed 134 images over 360 vblanks in 6.02 seconds. It spent 1.05 seconds in guest thread slices, about 0.88 seconds encoding draw batches on the GE worker and about 2 ms awaiting submission fences. Each of the 134 PSP frame flips was presented. The low menu frame count in that interval remains unexplained by those CPU and GPU timings.

The control with static shader variants and the optional linear variants disabled had a first-use WebGPU submission spend 7.94 seconds inside the JavaScript call. It presented only one image during its six-second sample. That confirmed the cost of the specialized path during cold transitions. Chrome displayed 141 images in the corresponding cold menu window, including a one-second wait while starting the scene.

After guest vblank 2400, Safari displayed 24.5–28.8 FPS and Chrome displayed 36.2 FPS in comparable six-second menu samples. Safari's main guest thread spent 4.78–4.84 seconds waiting in `sceGeListSync` and 1.14–1.23 seconds in guest slices. Chrome spent 5.24 seconds on 217 list waits, compared with Safari's 148–173 waits. The mean per-list wait was 24.1 ms in Chrome and 28.0–32.3 ms in Safari. The main thread spent about 2.65 ms per displayed image executing CPU slices in Chrome and 6.61–8.30 ms in Safari. The slice measurements include synchronous syscalls. Both backends were Wasm with zero generated JavaScript regions. The profiler measures guest waiting and execution separately from GPU fence timing.

An additional Safari run timestamped 185 `sceGeListSync` requests at each worker boundary. The median time from posting the request to receiving it in the GE worker was 25.04 ms. The median from receipt to processing was below the timer's resolution. Processing until the reply took 0.02 ms, and the reply took 0.22 ms to reach the CPU worker. In that run the CPU spent 4.98 seconds waiting in the syscall out of 6.08 seconds measured. The exact reason for the slow inbound delivery remains open.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
