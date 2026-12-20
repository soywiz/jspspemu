# PSP compatibility test candidates from PPSSPP

## Problem

The existing collection covers several demanding rendering cases but leaves gaps in disc timing, GPU readback, savedata and movie playback. A second game that repeats a test we already have adds less value than one that takes a different path.

## Test order

Start with the first five. They cover separate subsystems and have short checks. The final two require progress past the opening. The disc IDs below are examples listed by PPSSPP, with the original region indicated where it matters. Follow the links to the relevant compatibility setting or issue.

| Order | Title | Example disc ID | What to check |
| --- | --- | --- | --- |
| 1 | [Danganronpa](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L204-L216) | `ULJS00337` | Test small object targets during the first investigation at 1× and 4×. The CPU reads a color-coded buffer from VRAM. The demo (NPJH90164) uses the same path. |
| 2 | [Silent Hill: Shattered Memories](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2525-L2541) | `ULES01352` | Sweep the flashlight over the floor and check for flickering dark lines. Filtering precision affects the shadow comparison. |
| 3 | [Ridge Racer](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1621-L1630) | `UCES00002` | Accelerate and brake, then compare the speedometer colors. Rendering and RAM supply different parts of its palette. [Report #8509](https://github.com/hrydgard/ppsspp/issues/8509) |
| 4 | [Formula One 06](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L798-L801) | `UCES00238` | Cold boot twice and time the first race load. Unrealistically quick disc responses could prevent startup. Also check the frame limiter during loading. [Loading time](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L986-L988) |
| 5 | [Assassin’s Creed: Bloodlines](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1223-L1228) | `ULES01367` | Start with an empty stick, reach the first autosave, then restart and load from disk. Watch for a spurious card replacement warning. The original report used ULJM05571. [Report #12761](https://github.com/hrydgard/ppsspp/issues/12761) |
| 6 | [The Warriors](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1484-L1487) | `ULES00483` | Watch the animated logo and intro all the way through. Check for a freeze or audio drift at clip boundaries. [Report #8991](https://github.com/hrydgard/ppsspp/issues/8991) |
| 7 | [MotorStorm: Arctic Edge](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2503-L2511) | `UCES01250` | Compare the same race at 1× and 4×. Look for corrupted bands and count GPU copies while the game resizes its own target in 30 strips. [Report #16429](https://github.com/hrydgard/ppsspp/issues/16429) |
| 8 | [Twisted Metal: Head-On](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1979-L1981) | `UCES00018` | Listen separately for engine, impact and weapon effects while music plays. Restart the race and check again. [Report #10933](https://github.com/hrydgard/ppsspp/issues/10933) |
| 9 | [Gundam Battle Chronicle](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L234-L245) | `ULJS00122` | Finish several battles and return to the menu. Check GE synchronization and CPU timing if the game stops on results. |
| 10 | [Tactics Ogre: Let Us Cling Together (Japan)](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L288-L296) | `ULJM05753` | Check Japanese glyphs in menus and dialogue. This edition stores font data in mip levels. Western editions exercise a different path. [Report #5350](https://github.com/hrydgard/ppsspp/issues/5350) |
| 11 | [Burnout Dominator](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1641-L1645) | `ULES00750` | Drive from sunlight into cover and back. Check the lens flare and screen edges when the sun is occluded. [Report #11100](https://github.com/hrydgard/ppsspp/issues/11100) |
| 12 | [Spider-Man 3](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2553-L2561) | `ULES00938` | Bring the camera close to a wall. Check for red patches from interpolated vertex colors. |
| 13 | [Killzone: Liberation](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1475-L1479) | `UCES00279` | Compare frame times in combat and in quiet areas. Watch for slow palette effects that read a framebuffer. [Report #6207](https://github.com/hrydgard/ppsspp/issues/6207) |
| 14 | [God of War: Ghost of Sparta](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L2081-L2092) | `UCES01401` | Jump down in the Nexus of Atlantis. Check for a crash related to memory accesses near address zero. [Report #14958](https://github.com/hrydgard/ppsspp/issues/14958) |
| 15 | [Resistance: Retribution](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/assets/compat.ini#L1974-L1977) | `UCUS98668` | Check the Rotterdam Zone 04 boss stays visible and the fight progresses. The report describes a rare failure even on hardware. [Report #20421](https://github.com/hrydgard/ppsspp/issues/20421) |

## Verification and limits

Compared all 49 disc filenames across the local PSP compatibility folders, including the CHD, against the short list. Checked every proposed ID against the linked range in PPSSPP's `assets/compat.ini` at revision `cde820ca0632f70551369189e8f29146da5858c1`. The library already includes Chains of Olympus, which cannot exercise the Atlantis case in Ghost of Sparta. The first Ridge Racer is sufficient for the initial speedometer test because the sequel uses the same workaround.

These are historical cases to reproduce. No candidate disc was present to test in jspspemu. Filenames cannot identify mislabeled images. A successful boot alone misses many of the issues, so record the actual scene, game revision, render scale, active CPU backend and behavior before assigning a compatibility rating. Use a fresh game save for the Memory Stick check and compare the same camera position for graphical differences.

## Prompts

> hazme una lista de juegos que costaron emular en ppsspp que no tengamos ya, para ponerlos y probarlos

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
