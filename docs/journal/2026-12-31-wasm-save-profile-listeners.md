# Keep Wasm resume profiling out of save states

## Problem

Driver 76 failed to write a persistent slot when saved 40 vblanks after loading a checkpoint. The serializer reported an unsupported callback under `emulator/display/vblank/callbacks`. Wasm profile collection had attached host callbacks to the display signal that is saved with the guest. The same issue could prevent capturing a checkpoint for a CPU backend switch. Waiting until the follow-up profile windows expired let the existing build save.

## Change

Register the Wasm boot, follow-up, and post-save profiling callbacks as host observers of VBlank. Keep their subscriptions outside the guest display object, as with the existing presentation callback. Dispatch the observers on the same guest vblank before presenting the frame. The timing windows, compilation requests, local profile format, and guest save format retain their previous behavior.

## Verification

- A new test restores a slot and writes a new slot while the Wasm capture is still active, then loads that slot and checks the guest memory. It failed with an unsupported VBlank callback on the previous implementation. The fixed build writes the persistent slot.
- The profile tests drive the real display through a deterministic guest clock. An earlier test adapter tried to override the global performance clock and interfered with subsequent timer tests. The final adapter gives each display its own clock and verifies that canceled captures stay inactive on future vblanks.
- In headless WebKit and Chromium on macOS, Driver 76 at 4× saved at vblank 9,666, 40 vblanks after load. The second local file restored vblank 9,666 and advanced to 9,756. Both browsers then changed from Wasm to the JavaScript dynarec and back in the player settings, retaining the current game and guest vblank. No Dropbox requests occurred. Wasm reported zero generated JavaScript regions and zero Wasm failures in the tested windows.
- A separate WebKit replay advanced 20 vblanks after saving and read back 361 locally cached Wasm regions in 16 batches. The same save then restored at the recorded vblank.
- The production build passed. All 1,771 unit tests, 14 server checks, and six selected Wasm PSP CPU and display integration cases passed.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
