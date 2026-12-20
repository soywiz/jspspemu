# Silent Hill Origins — save round trip and remaining house work

## What worked

In the dedicated Chrome test profile, start a new European game, skip both intro scenes, and walk right from the truck to the first rear camera on the road. Save to the empty first slot and load immediately. The worker build with 9a1247fa reported both operations complete and continued presenting at 60 FPS. This was an actual Memory Stick round trip. The earlier probes inside the house checked the GE boundary only. The road test used a build with an experimental framebuffer branch, so it does not verify graphics restoration in the house.

## What remains

- The visible browser reached DHLEV3.RWS before both workers exited with an out-of-bounds DataView message. A temporary diagnostic read sprite endpoints while this happened. It assumed four expanded vertices per pair, which does not hold for projected sprites. No stack survived the shutdown. Do not attribute this to the game or claim a fix. Repeat without live instrumentation, preserving the worker exception stack in a test instance.
- At 4× the first floor produced 47 frames in 5.109 seconds. Of 2,511 GE profile samples, 1,045 were in uploadColorRows and 591 in getImageData. The CPU worker was idle for 1,706 of 2,400 samples. RGBA8888 passes read from 0x04170000 as a 512-row texture even when the sprite endpoints stayed within a small tile. The full range crosses the VRAM mirror. A local experiment bounded the clamped source rows, including the filter margin, and passed 443 unit tests, 51 WebGPU tests and 11 PSP texture cases. It still needs an in-scene measurement.
- A black square replaces the road shadow. Rebasing X=960–1024 into the last 64 columns of a 1,024-pixel RGB565 target passed the new isolated test at 1× and 2× but left the square unchanged. The source at 0x0404C000 contained a real 128×128 silhouette. The later texture read at 0x04020780 instead selected a depth snapshot with all 4,096 words equal to 0xFFFF. Trace which intervening depth clear owns these columns and when the texture is captured.

Neither graphics experiment was shipped. The local classification is slow with visual artifacts. Per the request to move on, resume the house later from the road in the temporary test profile, if still available.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
