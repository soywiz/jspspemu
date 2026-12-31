# Restore older saves after expanding the GE target cache

## Problem

The saved MediEvil Crypt checkpoint at guest VBlank 44,900 stopped loading after `b33fe4ee`. The decoder's initial error did not name the failing field. A diagnostic bundle identified the anchored `gpu.trackedTargetRegisters` buffer. The file held 48 bytes and the new renderer owned 60 bytes. The buffer only holds a cache of registers used to compute pending render-target ranges.

## Change

Recognize the older twelve-word anchored cache during decoding. Bind it to the current fifteen-word destination, restore the original payload and initialize the extra words to zero. Mark the cache as needing a fresh calculation. Keep buffer and view checks for other fields and keep the normal restore path for files that already use the current size.

## Verification

The unit regression failed on the published decoder. It verifies both known formats, the preserved guest region and live cache identity, and rejection of an unexpected cache size. The build, 1,790 unit tests and 14 local server tests passed.

The unchanged European Crypt checkpoint loaded in fresh headless WebKit and Chrome workers with Wasm at 4× and native textures. Both warm repeats presented 138 images in 140 guest VBlanks at about 59 FPS. WebKit also loaded the same file with JavaScript dynarec and the interpreter and produced 28 images in each 30-VBlank check. The Wasm runs generated zero JavaScript regions and reported zero Wasm failures. The tests used macOS Playwright WebKit and headless Chrome.

## First resumed frame

In a separate instrumented WebKit run, the first VBlank arrived after 179 ms. The interpreter executed 559,787 instructions before that VBlank. During the first 200 ms, the compiler thread handled 85 requests and spent about 117 ms emitting their code. Linking completed modules on the CPU worker accounted for about 9 ms over the same window. These timings overlap and are not additive. The warm repeat had a 21 ms maximum interval. The change restores access to the saved checkpoint. It does not change compilation or remove the cold hitch.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
