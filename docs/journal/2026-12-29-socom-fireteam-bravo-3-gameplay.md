# Verify the Fireteam Bravo 3 tutorial

## Verification

Tested the European retail ISO (`UCES01242`) in an isolated Chromium profile with Apple Metal WebGPU, 4× rendering and the Wasm CPU with its compiler worker. After acknowledging the one startup diagnostic for `scePspNpDrm_user.sceNpDrmSetLicenseeKey`, the game accepted the language selection, created the default Wraith profile, started a new campaign and reached the playable aircraft-carrier tutorial. Analog input moved the character and Select opened the objectives map. The initial storage errors were lookups for the empty profile and optional files. The locally hosted test ISO was the only game running in this profile.

At normal speed in the tutorial, 240 guest vblanks presented 119 images in 3.993 seconds (29.8 FPS). The 95th-percentile guest vblank interval was 17.65 ms and the longest was 18.73 ms. The CPU configuration reported zero generated JavaScript regions and zero Wasm failures in the observed session. Turbo was used to advance the briefing cinematic and disabled before the tutorial measurement.

Moved the 1,791,393,792-byte ISO from `@untested` to `ingame`. The file was verified by inode and size after the move. Later missions, live audio and multiplayer remain unverified. The startup notice still appears.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
