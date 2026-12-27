# Toggle frame generation with F4

## Change

F4 toggles the existing 2× frame interpolation setting and displays its state. It preserves the render scale and upscaler, and shares the settings button's preferences and worker update. The controls dialog documents the shortcut. Holding F4, modified key presses and typing into editable fields leave the setting alone.

## Verification

The Chrome settings test checked the toggle, persistence, repeat handling and editable fields. In The 3rd Birthday on localhost port 8001, the GE worker presented 42 original frames and generated 40 intermediate frames over a 1.4-second interval with F4 enabled. The generated count stayed at 40 after turning it off while original frames continued. The Lights demo already ran at about 60 FPS and generated zero intermediate frames, consistent with the existing cadence requirement of 24–45 ms between source frames. The WebGPU motion test exercises intermediate pixels, scene cuts and cancellation of stale frames.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
