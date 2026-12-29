# Verify Driver 76 render scale during gameplay

Loaded the same driving checkpoint in muted headless Chrome using the Wasm backend and Apple WebGPU. Pressing F6 cycled through the three render scales and returned to 1×. The GPU worker reported live presentations at each size.

| Scale | Visible render size | GPU color texture and canvas backing size |
| --- | ---: | ---: |
| 1× | 480 × 272 | 512 × 272 |
| 2× | 960 × 544 | 1,024 × 544 |
| 4× | 1,920 × 1,088 | 2,048 × 1,088 |

The display slot held the same CSS size throughout. The canvas uses the PSP’s 512-pixel row pitch and the player crops it to the 480-pixel visible width at each scale. The run covered the slot 4 driving scene with no browser errors.

## Execution metadata

- Date `2026-12-29`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
