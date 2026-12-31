# Add a browser debug console and test iPhone streaming

## Change

Exposed a developer API on `window.jspspemu` for opening installed or remote games, reading player state, controlling execution and graphics, capturing PNGs, and taking and restoring snapshots in memory. Guest breakpoints inspect scheduled PSP threads through the interpreter while armed. The WebGPU profiler records pipeline creation wall times and samples render and compute pass timestamps where available. Added a loopback streaming server that accepts explicit image files and serves byte ranges with CORS.

## Verification

The headless WebKit and Chromium runs opened the sample ISO through a separate HTTPS origin, received `206` responses, captured a nonblank PNG and restored the same snapshot twice. Both browsers collected GPU timestamps. The separate HTTP test covered preflights, HEAD, closed, open-ended, suffix and unsatisfiable ranges, and attempts to open an unlisted image. CPU tests covered breakpoints and single stepping in a branch delay slot for all three configured backends.

The final suite passed 1,802 unit tests and 15 server checks. The Deno WebGPU runs for `cpu/delayslot/branch` and `gpu/textures/rotate` passed on the interpreter.

Safari on iOS 26.6 loaded the sample ISO from the HTTPS tunnel and returned a 47,886-byte PNG. The test read GPU timestamps on the phone. Reloading the preview kept the installed game available, and the console opened WipEout Pulse from the library with shader collection enabled. At 2× with FSR and FXAA disabled, a two-second interval after launch measured 30.08 presented FPS and 60.17 PSP vblanks per second. The profile from launch held 506 sampled GE passes with 834.42 ms of combined GPU time and a 5.86 ms maximum. The GE pipeline creation calls took up to 0.06 ms of observed host call time. These calls can return before the driver finishes work, so the timings alone do not rule out compilation stalls.

An earlier in-session scale comparison reported 12–15 FPS at 2× and 13–16 FPS at 1×. That session used the experimental native mip build and kept the Inspector connected. The later launch measurement used the current atlas path and had logging disabled. The two measurements use different scenes and settings history and cannot establish the cause of the slowdown. A matched in-race capture is still needed.

Inspector console output truncated base64 screenshot strings. A single-use preview route accepted the image API's PNG Blob directly and wrote a 621,761-byte, 1024×544 PNG on the Mac. The route accepted one upload and kept the resulting file outside the public preview directory.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
