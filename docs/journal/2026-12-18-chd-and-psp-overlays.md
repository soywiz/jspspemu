# Direct CHD streams and PSP-style overlays

## Context

The user requested direct CHD support without libchd for Project Diva Extend, default fast RGB565 blending, and replacements for browser prompts that work from both a keyboard and a gamepad.

## Changes and investigation

The emulator reads a CHD as a random-access disc stream (`3af9707`), alongside its existing compressed-disc path. The attached Project Diva release exercised that route through boot; RTC accumulative time queries were also implemented in `22fb7fd`. The loader does not extract the entire game to a different file for playback.

The player now routes system questions through HTML overlays (`20823e5`). They preserve yes, no, and cancel semantics and use the PSP confirmation-button preference for cross or circle (`8425558`). The configured language determines the displayed labels. Fast RGB565 blending became the gameplay default in `741b850`; the precise path is available for tests and diagnostics.

## Verification

The recorded integration run passed seven of seven RTC and message-dialog checks. Boot probes and the browser page identified Project Diva after loading the supplied CHD. The notes do not imply support for every CHD codec or parent image.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
