# Keep Safari from exiting during GE pipeline creation

## Problem

Safari 27.2 on macOS 27.2.1 returned to the launcher after restoring the 4× MediEvil Resurrection checkpoint in Dan's Crypt. The failing command was the nonblocking PSP query `sceGeDrawSync(Peek)`. The CPU worker was waiting in the host mailbox while the graphics worker had not acknowledged the query. The same checkpoint completed in Playwright WebKit, where the longest cold interval was about 1.14 seconds. The failure reproduced with both the player save request and the replay harness in installed Safari.

## Change

WebKit now uses one GE shader for dynamic draw effects, including selection between per-draw and buffered texture planes. Raster, blend, depth and stencil settings still select the required WebGPU pipeline state. The texture and depth calculations use the same draw parameters and shader code.

A scheduled PSP thread on WebKit now gets the ordered GE peek reply through the worker port. The emulator pauses guest dispatch at the syscall until that result arrives. Interrupts, calls with dispatch suspended and inline calls with saved registers still use the synchronous path.

## Measurements

- The optional asynchronous linear mesh variants took about 1.3 seconds each in installed Safari. Removing those variants alone still reproduced the mailbox timeout. An asynchronous peek alone completed 240 guest vblanks in 17.26 seconds.
- With the asynchronous peek and optional variants disabled, the shader-specialized control created 23 base GE render pipelines. The final dynamic build created 14. The same 240-vblank route presented 238 frames in both builds. Cold totals for the control were 16.24 and 24.43 seconds. The initial prototype with dynamic effect branches took 13.10 seconds. The final dynamic build took 21.94 seconds, so the reduction in pipeline count has not established a repeatable reduction in cold startup.
- The final build also restored the Graveyard checkpoint and presented 238 frames in 7.24 seconds on its camera replay. Its longest interval was 1.47 seconds. The Crypt run still had a 15.84-second interval with work pending in WebGPU. These totals include guest execution, GPU submissions and readbacks.
- A compact texture sampler shared more code between filtering and mip levels. Its first version violated derivative uniformity. Moving the derivatives out of the branches validated on Safari. The replay took 17.72 seconds with an 11.10-second interval, within the control's range. The existing sampler remains in use.
- The same device reused pipelines when reloading a scene in the same session. WebGPU leaves compiled binary caches to the implementation. A persistent application cache could store pipeline state descriptors for prewarming. There is no API to restore compiled pipeline objects across browser sessions. [WebGPU pipeline creation](https://gpuweb.github.io/gpuweb/#dom-gpudevice-createrenderpipelineasync), [WebKit's Metal shader module implementation](https://github.com/WebKit/WebKit/blob/main/Source/WebGPU/WebGPU/ShaderModule.mm)

## Verification

- The production build passed, along with 1,447 unit tests and 14 local server tests.
- The new GE peek test failed when bundled with the previous GE client. The updated client passed it.
- All 81 GPU edge tests, 9 depth tests and 36 restore tests passed in Deno. The new dynamic shader case compared the render of buffered texture planes with separate triangles at 4×.
- Five PSP fixtures for GE queueing, callback state, interrupt suspension, lines and mipmapping passed with both Wasm and the interpreter.
- On the installed Safari at 4×, God of War: Ghost of Sparta reached the ship with the default CPU backend. A short gameplay sample presented 150 images over 240 guest vblanks in 3.99 seconds after the transition. A PSP import diagnostic appeared before the game menu and gameplay proceeded after it was dismissed. The 4× Chains of Olympus run with Wasm presented 149 images over 240 guest vblanks in 3.99 seconds as the battle scene loaded, then displayed about 29 FPS at the start of the fight. This test establishes that both games enter gameplay. The performance gap at 4× remains open.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
