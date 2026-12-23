# Power Stone Collection rendering baseline

## Verification

The European Power Stone Collection image draws overlapping glyphs in the opening autosave notice, including in otherwise isolated lines. I reproduced it at 4×, at 1× and at 4× with precise blending enabled. The same notice in the local copy of PPSSPP Web showed four readable lines. The reference browser page was served on loopback with external requests blocked.

The GE trace on the notice shows projected floating-point sprites with individual 16 × 32 CLUT4 textures. The same visible text is reproduced without the fast blend modes. This isolates the failure from render scale and fast blending. It does not yet distinguish texture coordinates, palette application or sprite expansion.

At the first arena introduction I measured 4.0 presented FPS at native resolution and 3.2 at 4×, with under 12% guest speed. The CPU and GE workers were mostly idle in the sample near character selection. In the first arena at 1×, a 2.3-second trace recorded 28,420 destination copies over eight presented frames. Every copy covered the 480 × 272 scissor and used source-over blending on a native RGBA4444 target. This identifies the repeated destination reads to investigate first. A 4× state was saved in slot 4 in the isolated local browser profile.

The game remains in `3. slow-and-visual-artifacts`. No source code or game classification changed in this investigation.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
