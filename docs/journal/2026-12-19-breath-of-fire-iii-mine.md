# Verify Breath of Fire III in the mine and after a state restore

## Problem

The European release was still classified as slow. The title alone could not establish whether combat, exploration and camera movement were playable.

## Verification

Started the production player at 2× from a fresh boot, entered a temporary name and continued with the default settings. The CAPCOM splash and title showed 29–30 FPS. The opening mine dialogue, Gary and Mogu encounter and the Whelp's Breath animation ran at 30 FPS. Walking on the bridges also held 30 FPS.

Saved to a separate test slot by the fallen miners. Moving right for about 1.7 seconds reached the purple crystals. After loading, the miners were back at the original position and the same input reproduced the walk and camera motion at 30 FPS.

## Result and limits

Moved the local disc from `5. slow` to `ingame`. No emulator change was necessary. The first battle and field passed this check. Later locations and longer sessions remain untested.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
