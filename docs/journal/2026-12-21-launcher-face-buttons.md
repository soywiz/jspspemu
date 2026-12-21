# Match the four face buttons on the launcher icon

## Problem

The two-button silhouette was legible at tab size but missed the PSP's diamond layout.

## Change and verification

The SVG now has four face buttons and a slightly wider shell. The first four-button draft put the right button against the edge. Widening the shell preserves a white margin. The button count test failed on the previous icon and all six server tests passed after the change. Chrome rendered the declared asset at each size below.

## Limits

At 16 pixels the buttons are dots. The individual button symbols would be smaller than a pixel.

## Screenshots

Chrome preview at 16, 32 and 96 pixels with the same backgrounds. The right pair becomes a four-button diamond.

![Before, tab icon face buttons](./images/2026-12-21-launcher-face-buttons/before.png)

![After, tab icon face buttons](./images/2026-12-21-launcher-face-buttons/after.png)

## Prompts

> solo dos botones a la derecha?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
