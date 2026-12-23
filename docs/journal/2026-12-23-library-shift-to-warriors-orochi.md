# PSP library checks from Need for Speed Shift to Warriors Orochi

## Scope

This completes the [first twelve checks](2026-12-23-library-driver-to-monster-hunter.md). I opened the remaining seventeen discs in the same isolated Chrome profile with WebGPU through the local file picker. I used fast-forward to navigate long introductions and disabled it for timing checks. A low rate with multiple games running did not establish a performance problem. For isolated tests I closed other game tabs or paused guest dispatch in their workers with `pauseForSnapshot()` and checked their frame counters. No test hooks shipped in the player.

The full set of 29 files left `@untested` empty. Fifteen reached `ingame`, five went to `5. slow`, two each had visual issues, combined slowdown and visual issues, a stall after starting, or failed to reach the title screen. One failed while loading its ELF. The 29 destination paths were all verified. The classifications describe the first observed problems, which can include title-specific behavior or translation issues.

## Results

| Game | Folder | Checkpoint |
| --- | --- | --- |
| Need for Speed Shift | `ingame` | Created a profile, relaunched alone and confirmed the Scirocco livery to enable Race. Face Off went from 1% at 43 mph to 3% at 58 mph with input. Sampled 29.8 presentations/s and 100% guest speed over 3.25 seconds. Concurrent profile menu rates gave a misleading slowdown. |
| NHL 07 | `ingame` | Declined autosave, assigned the controller to Edmonton to avoid CPU-only play, and reached the first period against Carolina. The game clock advanced from 19:58 to 18:15. |
| Pangya — Fantasy Golf | `0. no-boot` | Two cold starts, including one without fast-forward, stayed black. The worker clock advanced at 59.9 vblanks/s with zero presentations. The last logged open was umd1:. |
| Peggle | `ingame` | Selected single player and played the opening board. Reached 11,070 points and the free ball animation at about 60 FPS at normal speed. |
| Power Stone Collection | `3. slow-and-visual-artifacts` | Save prompts and collection menu text had overlapping rows of glyphs. The first Power Stone match in Mahdad drew both fighters. With no other game in the test session the sample gave 2.1 FPS and 4.9% guest speed. |
| Pursuit Force — Extreme Justice | `2. hangs-ingame` | Created a save and reached the wedding movie. After the movie the screen stayed black, including repeated Start and Cross input at normal speed. Main thread waiting on vblank at 0x089FBB6C, two audio threads waiting on output, 59.9 vblanks/s and zero presentations. |
| Ridge Racer 2 | `ingame` | Named the driver and enabled autosave. Reached a twelve-car Seaside Route race with a working tachometer, mirror and lap timer. Pausing the other guests raised the sample from 35–47 FPS to 60.2 FPS over 3.7 seconds. |
| Rock Band Unplugged | `5. slow` | The logo appeared frozen on two short runs. A longer cold start opened PREVIEW_CACHE after 47.7 seconds. Quick Play reached the Controls tutorial, but animations advanced at 0.8–1.3 FPS with no other games running despite 60 vblanks/s. bbe_main repeatedly waited on the gefinish semaphore. Saved slot 1 for investigation. Full song play remains unverified. |
| SD Gundam G Generation Over World (CHD) | `ingame` | Accepted system data creation. After the opening exchanges, moved Unicorn Gundam on the tactical grid and opened Attack / End at 29.7 FPS, 99% guest speed. |
| SOCOM Fireteam Bravo 2 (Press Disc) | `ingame` | Created a profile and saved the campaign. Back left the mission briefing text and made the Launch tab selectable. Deployed in Nido de águilas and moved towards the snowy path with Sandman and Wraith on the HUD at 60 FPS. |
| SOCOM Tactical Strike | `5. slow` | Created the profile, deployed from Insurgencia and reached the four-soldier command tutorial and pause menu. With the other games suspended, two samples gave 21.4 and 22 FPS at 71–74% guest speed. The visible grain may be an intentional effect. |
| Star Wars — The Force Unleashed | `5. slow` | Started Force Duel and fought Kento Nion. With the other games suspended, two combat samples of 4.25 and 4.10 seconds both gave 48 FPS and about 80% guest speed. The preceding cinematic reached 55.6 FPS. |
| Street Fighter Alpha 3 MAX | `ingame` | Confirmed starting without auto-load, selected Ryu and played against R. Mika. At 92 seconds the fighters had lost health and the score was 900. Measured 60 FPS and full guest speed. |
| Syphon Filter — Logan's Shadow | `5. slow` | Created a profile, saved and walked through the training room to the crates and back. Isolated movement samples gave 56.0 and 51.9 FPS (93.5% and 86.6% guest speed). |
| Taiko no Tatsujin Portable DX | `ingame` | Declined retrying the empty load, entered a name, played the drum tutorial and selected One day. The score advanced from 2,550 to 6,210 with face button input at 60 FPS. |
| Tekken 6 | `5. slow` | Played two rounds of Arcade stage 1 with Lars against Miguel on the snowy stage. Three samples with the other guests paused measured 55.7, 56.5 and 56.9 FPS (93–95% speed). Close to 60 but consistently below during the fight. |
| Warriors Orochi | `ingame` | Left the team tutorial, selected Next and Fight, and moved across the first area in Battle of Ueda Castle. After the opening scene the isolated sample reached 30.1 FPS and 59.9 vblanks/s at full guest speed. |

## Verification and limits

I checked that the original paths were absent and the destination files were nonempty after moving them without overwriting existing files. The disc images and test saves stayed outside Git. These short checks do not establish full compatibility, audio quality or sustained performance. No game was promoted to `perfect`.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
