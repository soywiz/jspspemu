# Release outgoing VRAM snapshots when loading a state

## Finding

A WebKit trace of WipEout Pulse at 4× located synchronous canvas reads in the outgoing GE state. The reads went from `GeListProcessor.command` through the deferred color and depth writes to `LazyFramebufferReadback.readRegion`. Three restores recorded one, five, and four reads of at least 1 ms during the load. The following 420 guest vblanks in each run recorded zero reads of that size. The cold run also had a long interval after the load, so removing these reads only addresses part of the wait.

## Change

Loading a portable state validates that it will overwrite the current VRAM range. After the renderer is quiescent, the emulator releases its outgoing texture references and deferred VRAM writes. The split GE worker releases its own deferred writes before acknowledging the reset. A draw completion on the retired GE processor can no longer publish VRAM ownership into the replacement session. State capture still resolves VRAM before serializing it. LoadExec still follows its separate path for preserving VRAM.

## Verification

- The portable-state regression detected a read of outgoing VRAM on the previous revision. The fixed version releases the write without reading it, restores the saved byte, and retains the outgoing write if validation or renderer preparation fails.
- The build passed. All 1,809 unit tests and 15 server tests passed. Four Wasm PSP fixtures passed, covering render-target copies, overlapping transfers, lines, and triangle strips. An initial run selected a sprite fixture absent from this checkout.
- Restored the same European WipEout Pulse checkpoint at guest vblank 5,461 on headless macOS WebKit. Used split workers, Wasm, 4×, xBRZ textures, a mobile viewport, and disabled FSR and FXAA. Load times were 80.70, 81.78, and 62.84 ms before the fix and 68.66, 58.44, and 54.84 ms afterward. All three fixed restores recorded zero synchronous framebuffer reads of at least 1 ms. The two warm replays measured 59.59 and 59.62 presented FPS. The longest interval in the cold replay remained 128 ms.
- The same checkpoint advanced by 420 vblanks in each Chromium split-worker and WebKit unified-worker replay. All browser replays reported zero JavaScript dynarec compilations and zero Wasm compilation failures.
- Launched the race on a physical iPhone through the development tunnel, streamed the local CHD with HTTP 206 responses, and restored the same starting checkpoint. With the phone's JavaScript CPU backend, split workers, and FXAA disabled, the 10-second measurements without FSR gave 36.5 FPS at 1×, 30.7 at 2×, and 13.1 at 4×. The initial 2× run with FSR gave 30.1 FPS. Each measurement starts at the same guest state and holds the accelerator for the same host duration. The slower runs cover less of the track. The resolution sweep supports a rendering cost on this phone. It does not separate GE, GPU, and compositor costs, or measure Wasm on the phone.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
