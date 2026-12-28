# Play through the cemetery and into Colombia

## Verification

Continued the European v2.00 disc from QA slot 5 with the [resident sprite texture fix](2026-12-28-splinter-cell-resident-sprite-textures.md), Chrome WebGPU, the JavaScript dynarec, 4× internal rendering, and xBRZ. Completed the cemetery tutorial, including movement, crouching, both door interactions, and the final objective at the gravestone. Samples of the route after the original checkpoint were generally 29–30 FPS with the guest clock at about 100% of real time. The game showed the transition movie and the Colombia briefing, then loaded the playable camp.

| Colombia sample | Duration | Presented FPS | Guest speed |
| --- | ---: | ---: | ---: |
| Movement and camera rotation near the burning wreck | 5.71 s | 29.8 | 100.0% |
| Through the vegetation toward the night-vision prompt | 4.14 s | 29.7 | 99.9% |
| Night-vision activation and movement | 6.22 s | 29.0 | 97.5% |
| Movement and camera rotation with night vision active | 6.42 s | 29.8 | 99.6% |

The night-vision pass drew the vegetation and the soldier near the tent. Quick save used two empty slots in the isolated QA browser. Slot 4 holds the camp entrance, and slot 3 holds the tent approach. Switched night vision off and moved the camera, then loaded slot 3 and observed the original viewpoint and night-vision effect return. Slot 5 and the existing in-game profiles were preserved.

## Classification

Moved the local disc from `5. slow` to `ingame`. The move preserved the file's inode and byte size. The extended route covered the known slowdown and the first campaign transition. The rest of Colombia, later missions, and audio fidelity still need testing. This step required no source change.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
