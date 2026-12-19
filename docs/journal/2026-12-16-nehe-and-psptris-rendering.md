# NeHe geometry and PSPTris framebuffer copies

## Problem

Several NeHe demos were black or incorrect. Lessons 6 through 8 lost parts of a rotating cube, lesson 10 sometimes lost floor or ceiling geometry, and PSPTris lacked its in-game background.

## Changes and investigation

The debugging separated draw inputs and texture filtering from camera-dependent geometry and framebuffer ordering. The GE now reads vertices and indices from its bus view (`864991d`) and honors the mipmap enable bit in texture filtering (`76b1180`). Lesson 10 subdivides the large floor and ceiling tiles (`4013657`). GE framebuffer writes now finish before a subsequent block transfer reads them (`b0bdcf8`), which addresses the copy used by PSPTris.

Rotation and camera motion are part of the regression exercises. A stationary screenshot can hide depth, clipping, and large-polygon problems. A rendering command may also appear to work while a later VRAM transfer still reads the wrong version of its destination.

## Verification

The retained browser captures cover the affected NeHe lesson numbers on JavaScript, the interpreter, and WebAssembly. The transfer and display-list fixtures exercise the PSPTris ordering dependency. Thread start and stop messages were moved to debug level separately in `22911c0`.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
