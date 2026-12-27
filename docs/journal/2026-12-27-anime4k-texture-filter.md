# Anime4K for GE textures

## Change

Anime4K is available under Texture Filter and in developer tools. Eligible GE textures use the existing 2× CNN above native render resolution in Fast mode. The texture cache distinguishes the reconstruction method and retains native rows for minification. The shader keeps source alpha and transparent RGB, and samples each atlas tile with bounded bicubic near edges where the CNN could reach neighbouring tiles. VRAM feedback, mipmapped textures and accurate rendering retain their existing paths. Gameplay textures, presentation and launcher artwork have separate preferences.

## Verification

`pnpm build`, 676 unit tests, 63 scaled-edge GPU tests and four presentation GPU tests passed. The first shader revision applied a scalar bit mask to a coordinate vector. Chrome and Deno both rejected it while parsing the shared shader, including when opening a game with Anime4K presentation selected. The corrected vector mask passed both engines. An existing deferred resize fixture also needed its canvas format set to model the direct canvas path.

Chrome launched the CLUT sample at 4× and switched the gameplay filter on a frozen frame. The GE worker replaced the xBRZ cache image with the Anime4K result. Presentation filters stayed disabled. The autosave prompt and NeHe lesson six did not cache eligible textures in the observed scenes, so the CLUT sample supplies the visual comparison. At native resolution there is no GE texture reconstruction. The CNN costs more on texture changes than on cached draws, and the 2× result limits that cost.

### Before

![Frozen CLUT demo at 4× with xBRZ texture filtering](images/2026-12-27-anime4k-texture-filter/before.png)

### After

![Same frozen CLUT demo at 4× with Anime4K texture filtering](images/2026-12-27-anime4k-texture-filter/after.png)

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
