# Selecting games for performance and HLE coverage

## Problem

A working boot screen alone gives little evidence about performance at 4× or the firmware functions exercised later.

## Findings and checks

Compared the local inventory against [PPSSPP compatibility settings](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/assets/compat.ini) and its HLE code. Selected Split/Second for reduced-precision framebuffer effects, Midnight Club LA Remix for variable frame cadence and Phantasy Star Portable 2 for depth precision. The [Test Drive Unlimited report](https://github.com/hrydgard/ppsspp/issues/7347) also makes sustained driving useful to test alongside Midnight Club 3.

For less common firmware paths, check SOCOM Tactical Strike during [video conversion and blocking audio](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceMpegbase.cpp#L705-L712) and SD Gundam G Generation Overworld when [decoding custom music](https://github.com/hrydgard/ppsspp/blob/ee224a78aaec4f103eb1fc0cc41f6273b3336f10/Core/HLE/sceMp3.cpp#L739-L753).

## Limits

These are test candidates. A compatibility flag in another emulator cannot establish a defect here. Compare guest time against host time at 4×, count real presents with interpolation disabled and check scene-specific cadence.

## Prompts

> qué más juegos testearías? y juegos que cubran funciones HLE que no usen todos los juegos

> nos interesa juegos que ejecuten lentos, que sean representativos etc.

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
