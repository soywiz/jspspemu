# Deliver zero-delay pictures from the MPEG 1.04 work area

## Problem

WipEout Pure (Europe) reached its title screen on JavaScript dynarec and Wasm but stayed at a blank profile after Start. Its 24-sector transition supplied 48 AVC access units and received 47 pictures. The guest continued polling an empty ring and waited for the missing picture before calling `sceMpegAvcDecodeStop`. The [earlier zero-delay fix](2026-12-20-wipeout-pure-video.md) applied through a Media Engine descriptor. The [MPEG 1.04 layout](2026-12-20-daxter-legacy-mpeg.md) intentionally omits that descriptor because it extends past the legacy guest allocation.

## Change

Track SEI picture timing in the host-side decoder state for the legacy PSMF ring. Drain a picture from OpenH264 when the stream specifies zero output delay and there is no older picture pending. Positive delays retain the normal delayed output. The host state resets with the codec and keeps the legacy guest work area intact.

![WipEout Pure waiting at an empty profile screen](images/2026-12-29-hle-legacy-mpeg-zero-delay/before.png)

![WipEout Pure offering its three profile actions](images/2026-12-29-hle-legacy-mpeg-zero-delay/after.png)

Both captures use a fresh European disc boot, English, JavaScript dynarec, Apple WebGPU at 2× and a 980 × 600 viewport. The control bypasses the legacy picture-timing branch. The screenshots show the same transition after Start.

## Verification

- The new guest regression returned zero pictures for the first zero-delay access unit on all three CPU backends before the change. It now verifies three immediate pictures in an MPEG 1.04 context, a delayed picture from the unmodified fixture, and an empty final Decode Stop for the immediate sequence. The existing legacy work-area test still verifies the neighboring guest memory.
- The production build, all 1,478 unit tests and 14 local server checks passed. Seven captured PSP MPEG and PSMF cases passed on JavaScript dynarec, interpreter, and Wasm.
- The browser player delivered 48 pictures and closed the transition on JavaScript dynarec and Wasm. On JavaScript dynarec it also created and saved a profile and reached the main menu. The pinned HLE inventory remains at 528 pairs across 102 libraries because this change corrects an existing export.
- Separate startup traces loaded Infected and three European SOCOM titles from their local discs. The SOCOM titles imported the analog input path. Fireteam Bravo 3 imported the NP roster and authentication requests, which were not called during the startup window. These observations do not verify their recording or online gameplay paths.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
