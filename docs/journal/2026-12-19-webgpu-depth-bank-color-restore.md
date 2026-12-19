# Restore overlapping color and depth surfaces on WebGPU

## Problem

WipEout Pulse switches between a 512-wide depth plane and 256-wide RGBA surfaces at the same physical addresses. Restoring those surfaces used CPU readbacks and repeated uploads. A full depth write then downloaded the old color again before replacing it.

## Change and investigation

Reuse the existing depth bank conversion on the GPU. Copy the portions still owned by each snapshot to the color staging buffer, honoring both the narrow guest pitch and the 512-wide host packing. At 1× the compute pass writes narrow rows directly. Full-width native RGBA retains its bulk copy. Complete banks in the default depth layout supersede earlier writes without reading them. The generic memory path remains for partial banks and other translations.

## Verification and risks

A real WebGPU test initially threw on an unexpected download. It now rebinds a translated bank at 1× and 2×, checks the RGBA words and zero-filled tail across shifted targets and replaces the bank with depth. Both standalone restore tests, the build, 297 unit tests and 11 PSP graphics tests passed. A browser run on Moa Therma White advanced from about 13–15 to 17 FPS, with three downloads per frame instead of six. Some texture reads still request padding beyond the rendered rows. These measurements vary with the scene and host load.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
