# Add a browser debug console and test iPhone streaming

## Change

Exposed a developer API on `window.jspspemu` for opening installed or remote games, reading player state, controlling execution and graphics, capturing PNGs, and taking and restoring snapshots in memory. Guest breakpoints inspect scheduled PSP threads through the interpreter while armed. The WebGPU profiler records pipeline creation wall times and samples render and compute pass timestamps where available. Added a loopback streaming server that accepts explicit image files and serves byte ranges with CORS.

## Verification

The headless WebKit and Chromium runs opened the sample ISO through a separate HTTPS origin, received `206` responses, captured a nonblank PNG and restored the same snapshot twice. Both browsers collected GPU timestamps. The separate HTTP test covered preflights, HEAD, closed, open-ended, suffix and unsatisfiable ranges, and attempts to open an unlisted image. CPU tests covered breakpoints and single stepping in a branch delay slot for all three configured backends.

The final suite passed 1,802 unit tests and 15 server checks. The Deno WebGPU runs for `cpu/delayslot/branch` and `gpu/textures/rotate` passed on the interpreter.

Safari on iOS 26.6 loaded the sample ISO from the HTTPS tunnel and returned a 47,886-byte PNG. The test read GPU timestamps on the phone. Reloading the preview kept the installed game available, and the console opened WipEout Pulse from the library with shader collection enabled. At 2× with FSR and FXAA disabled, a two-second interval after launch measured 30.08 presented FPS and 60.17 PSP vblanks per second. The profile from launch held 506 sampled GE passes with 834.42 ms of combined GPU time and a 5.86 ms maximum. The GE pipeline creation calls took up to 0.06 ms of observed host call time. These calls can return before the driver finishes work, so the timings alone do not rule out compilation stalls.

An earlier in-session scale comparison reported 12–15 FPS at 2× and 13–16 FPS at 1×. That session used the experimental native mip build and kept the Inspector connected.

A subsequent comparison restored the same WipEout attract-mode racing scene on the iPhone before each 6.5-second sample. It used the current atlas path, the JS backend, split workers and logging disabled. FSR, FXAA and frame interpolation were disabled. At 2×, 1× and 2× the player presented 13.54, 14.71 and 13.63 FPS, respectively. The PSP vblank and flip rates matched the presented rates. The sampled GE passes averaged 3.88, 1.17 and 3.32 ms, with maxima of 27.66, 12.47 and 27.96 ms. There were no pipeline creation calls during these warm intervals. Scaling clearly raised GPU geometry time, while lowering the scale recovered only about one presented frame per second. These observations leave the CPU, GE worker synchronization and time outside the sampled passes to investigate.

The attempted CPU-backend comparison ended when the iPhone reloaded the page. The recent Jetsam reports available over USB did not include that incident. The cause of the reload and the Wasm comparison remain unverified.

Inspector console output truncated base64 screenshot strings. A single-use preview route accepted the image API's PNG Blob directly and wrote a 621,761-byte, 1024×544 PNG on the Mac. The route accepted one upload and kept the resulting file outside the public preview directory.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
