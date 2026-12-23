# PSP library checks from Driver 76 to Monster Hunter Portable 3rd HD

## Scope

The local `@untested` folder had 29 unclassified discs. I opened the first twelve through the player file picker in a headless Chrome profile with WebGPU, a separate test Memory Stick and the desktop settings. I used fast-forward on introductory sequences and repeated suspicious cases at normal speed. The served `app.js` and `emulator_worker.js` matched the local build byte for byte before temporary worker instrumentation for inputs and timing.

Some games selected Load on an empty profile list. Back and New Profile worked, so an empty load screen alone did not justify a loading failure. Concurrent tabs also depressed frame rates, particularly in Iron Man. Only the stated checkpoints were tested.

## Results

| Game | Folder | Checkpoint |
| --- | --- | --- |
| Driver 76 | `4. visual-artifacts` | Started a new profile and entered the first street sequence. Large triangular geometry stretched across the road and cars on multiple camera cuts. |
| Earth Saver Plus | `4. visual-artifacts` | Stage 01 took movement and bomb input at 60 FPS. English tutorial lines extended past the right edge of the panel. Cause unconfirmed. |
| Field Commander | `ingame` | Created a profile, confirmed a 24 KB save and reached Turn 1 with the fog of war tutorial on the tactical map. |
| Grand Knights History (CHD) | `ingame` | Selected Avalon, named the order and captain, and entered the tactical battle tutorial with skill selection. |
| Iron Man | `ingame` | The cave scene reached the movement and camera prompts. Moving the suit advanced the tutorial. The HUD rose from 14 FPS during concurrent screening to 52–55 FPS with the other game suspended. |
| Jackass — The Game | `2. hangs-ingame` | Dismissed a Memory Stick warning, passed Jeff's Tips and reached Pachinko Precipice. The canyon view stopped at 0 FPS and Start did not bring up pause. Retest the stall separately. |
| Juiced 2 | `3. slow-and-visual-artifacts` | Created a driver, took the invitation bet and accelerated in the first HIN race. The rear bodywork showed broken black patches in successive views. The grid ran at 14 FPS alone and the race at about 11 FPS with another tab open. |
| Kurohyou 2 (CHD) | `0. no-boot` | Stopped at the initial loading spinner at 0 FPS on two launches, including one at normal speed. The disc was opened but never reached the title screen. |
| L.A. Rush | `ingame` | Selected a new profile, passed Ty's call, accelerated the blue car into the wall and saw the speedometer respond. The sample gave 29.4 FPS and 58.6 vblanks/s at normal speed. |
| Trails in the Sky | `ingame` | Changed Load to Start, advanced the indoor dialogue and the opening movie, then moved Estelle and Joshua from the dining room towards the door. The party HUD was visible. |
| M.A.C.H. | `ingame` | Created a profile with the keyboard, saved it and launched Arcade at Horno. Flew at 370 mph with seven opponents, 59 FPS over 2.2 seconds at normal speed. |
| Monster Hunter Portable 3rd HD | `1. load error` | Loading the HD edition stopped with OutOfMemoryError immediately after the EBOOT ELF section headers. The launcher returned before any game frame. |

## Verification and limits

I checked that the original paths were absent and the destination files were nonempty after moving them without overwriting existing files. The disc images and test saves stayed outside Git. These short checks do not establish full compatibility, audio quality or sustained performance. No game was promoted to `perfect`.

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
