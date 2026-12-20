# Keep zero-alpha RGB visible when scaling PSP textures

## Problem

After fixing the GE color test, the Tales of Phantasia menu appeared at 1× but vanished at 2× with xBRZ. The game uses a single-bit alpha value to select pixels for different passes. An alpha of zero can still supply visible RGB when blending is off.

## Investigation and change

Compared a captured GE submission with scaling enabled and disabled. A replay without magnification preserved the menu. Both xBRZ and the bounded bicubic kernel multiplied RGB by alpha before filtering. The zero-coverage case discarded all color. These paths now keep the original texel's RGB at zero coverage and retain premultiplied filtering around partially covered edges.

## Verification

Replayed the same 512×480 intermediate menu target at 2× with xBRZ, submission 1110, without changing the selection. Chrome also displayed all four options in the final scaled image.

![The upscaled title screen with all four choices missing](images/2026-12-20-zero-alpha-filter/before.png)

![The same xBRZ frame with the menu and highlighted Continue option](images/2026-12-20-zero-alpha-filter/after.png)

The zero-alpha test first read black instead of 0x80ff40. All 20 WebGPU edge tests passed, including the transparent matte check and both filters. The build, 364 unit tests and server test passed. Chrome accepted Up and Circle on New Game, then the default name and the opening story. Continue is still selected initially. Filtering mixed alpha around exact color keys remains a risk.

## Prompts

- Sale continue en vez de new game no?

## Execution metadata

- Date 2026-12-20
- Provider OpenAI
- Model Unavailable (not exposed by runtime)
