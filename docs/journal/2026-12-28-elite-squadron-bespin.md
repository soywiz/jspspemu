# Verify Elite Squadron in ground and space combat

## Verification

- Booted the European Star Wars Battlefront: Elite Squadron disc `ULES01214` in isolated Chrome at `03020e24`. Used the JavaScript dynarec with separate CPU and GE workers, WebGPU at 1920 × 1088, and xBRZ textures. The game reached the title screen and the Single Player menu without an emulator error dialog.
- Entered `EliteQA` through the PSP keyboard and saved it in the first empty slot of the isolated Memory Stick. Dropbox was disconnected. Reloaded the page, started the same disc again and selected the saved profile. The PSP utility reported that loading completed and Single Player opened with the profile active.
- Played Bespin Conquest in the Galactic Civil War era as the Rebel Alliance. From the Northern Landing Pad, moved, fired, and later exercised the respawn flow. Launched the same map again from the Space selector, deployed an X-Wing, and sampled flight with the weapon input held. Both scenes displayed their HUD, terrain or ships, and AI activity.

| Bespin sample | Wall time | PSP clock | PSP vblanks | Presented frames |
| --- | ---: | ---: | ---: | ---: |
| Ground | 6.006 s | 5.989 s | 358 | 120 |
| Space | 6.004 s | 6.006 s | 360 | 120 |

The samples presented about 20 unique frames per second with the PSP clock running at about real time. They cover short gameplay intervals, not a complete match or sustained performance in other maps. Live travel between fronts, campaign, multiplayer, and audio fidelity still need testing.

## Classification

Moved the local disc from `@untested` to `ingame`. The file retained its inode and its 1,683,685,376-byte size. No source change was needed for the verified flows.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
