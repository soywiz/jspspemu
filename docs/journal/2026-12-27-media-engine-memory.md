# Allocate Media Engine RAM for PSP firmware modules

## Problem

Def Jam: Fight for NY: The Takeover reached its title screen after the [UMD path table fix](2026-12-27-umd-iso-path-table.md). At startup its SAS module requested 46,644 bytes through `sceMeMemory_driver` NID `0xC86500E3`. The unresolved import showed a warning over the game's opening credits.

## Change

The Media Engine exposes its local heap through `sceMeMalloc`, `sceMeCalloc`, and `sceMeFree`. It reuses free blocks, aligns returned addresses to 64 bytes, and clears the requested bytes for `calloc`. It reserves the existing Audiocodec workspace and keeps these allocations in Media Engine RAM. The driver binds both NID sets for these calls. [Jpcsp legacy driver](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/psplibdoc/modules150/sceMeMemory_driver.java) · [Jpcsp allocation calls](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceMeMemory.java) · [Jpcsp Media Engine heap](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/mediaengine/MEEmulator.java)

## Verification

- The regression test failed before the driver was registered. It now covers the old and new NIDs, byte clearing, alignment, reuse, and allocation failures. The build, 685 unit tests, 12 local server tests, and the `audio/sascore/sascore` and `audio/audiocodec/basic` integration fixtures passed.
- At 4× in Chromium, the SAS call returned `0x10000` and the game showed its opening credits without the warning.
- The earlier path table fix already reached one-on-one play as Baxter against Blaze. Two short 4× samples showed 56–57 presented FPS while idle and using movement and attack controls. The local ISO moved from `0. no-boot` to `ingame` after combat was verified.
- The build with both fixes completed the match and reached the rematch menu. A 15.5-second sample over the end of the match presented 929 frames at 4×. Quick save and quick load restored slot 1 and rewound the guest clock by about 1.4 seconds. Story mode and longer sessions remain unverified.

![The Media Engine warning covers Def Jam's opening credits](images/2026-12-27-media-engine-memory/before.png)

![The opening credits are visible after the Media Engine allocation](images/2026-12-27-media-engine-memory/after.png)

Both captures are from the same opening credits in the European release at 4×, about 6.6 guest seconds after launch.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
