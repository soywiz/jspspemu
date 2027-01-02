# Pace idle fast-forward while a remote VBlank draw completes

## Reproduction

Restored the Los Angeles Quick Race checkpoint in European Midnight Club L.A. Remix (`ULES01144`) at guest VBlank 7,275. Desktop Chrome used split CPU and GE workers, Wasm, Apple WebGPU at 4× and xBRZ. Both runs advanced 600 guest VBlanks with the same acceleration input. The cold pass compiled guest code on demand after restore. The immediate repeat retained the process's ordinary Wasm cache.

| Playback | Stock presentations, cold / repeat | Updated presentations, cold / repeat | Updated longest interval, cold / repeat |
| --- | ---: | ---: | ---: |
| Normal | 456 / 479 | 451 / 479 | 144.55 / 28.30 ms |
| Fast-forward | 23 / 26 | 593 / 593 | 176.73 / 37.90 ms |

Stock fast-forward reached 600 VBlanks in 0.94 and 0.66 seconds. With the render wait it took 14.54 and 13.64 seconds, giving 40.80 and 43.46 presented FPS. Normal playback measured 44.75 and 47.88 FPS on stock, then 44.27 and 47.88 FPS with the change. Every replay recorded zero JavaScript dynarec compilations and zero Wasm failures. The fast-forward result recovers rendered race progress and still leaves this scene below 55 FPS.

## Change

The fast-forward clock already waits for local render work before jumping to its next idle deadline. In split-worker mode that signal belongs to a different GE instance. The CPU could jump through hundreds of VBlanks while it was waiting for a single GE draw. The GE client now exposes outstanding VBlank draw waits to the idle clock. The client clears each wait when the draw completes or the worker reports that the guest must advance a stalled list. Reset and disconnect also clear the idle hold. The normal clock and runnable guest threads keep their existing scheduling paths. This preserves the guest-visible behavior of suspending the caller of a blocking draw sync. [PPSSPP HLE](https://github.com/hrydgard/ppsspp/blob/master/Core/HLE/sceGe.cpp) · [Jpcsp HLE](https://github.com/jpcsp/jpcsp/blob/master/src/jpcsp/HLE/modules/sceGe_user.java)

## Verification

- The regression uses a remote GE reply to check idle clock suspension, wakeup after draw completion, and wakeup when a stalled draw needs guest work. The initial fixture let automatic guest dispatch run between two assertions. Pausing dispatch for those synthetic transitions isolated the fast-forward clock. With that fixture the prior implementation advances the idle clock early, and the updated implementation holds it until the reply.
- At 1× and 4× with native textures and fast-forward, the same 360-VBlank sequence produced 358 presentations in every launch. The two 1× replays reached 42.23 and 42.49 FPS. The two 4× replays reached 41.81 and 41.85 FPS. The scaled pixel workload is a small part of the end-to-end difference in this race.
- At 4× with fast-forward, WipEout Pulse presented 657 images over 660 VBlanks at 104.94 FPS in Moa Therma White, and WipEout Pure presented 599 over 600 VBlanks at 69.83 FPS in Vineta K. Cold peaks were 94.74 and 123.31 ms respectively. Both used split WebGPU and ordinary demand-driven Wasm compilation. This covers the sampled track sections.
- The build passed, along with 1,844 unit checks, 15 server checks, and 10 focused Wasm integration checks covering VBlank, display-list queues, callbacks, interrupts, and signals.

## Execution metadata

- Date — 2027-01-02
- Provider — OpenAI Codex
- Model — Unavailable (not exposed by runtime)
