# Verify The Sims 2 through the first conversation

## Problem

The European release remained in the no-boot directory after the [file-backed AVC work](2026-12-18-retail-no-boot-triage.md). The logo can stay on screen for several seconds while the FPS counter drops to zero.

## Findings and checks

Cold booted `34ff89a1` in Spanish. The logos completed, the main menu opened and the character creator accepted a new name. After the desert sequence, dismissed the controls page and walked around the garage using the analog keys. A fresh page restored slot 4 at the garage entrance. Walked to Óscar del Fuego and started a conversation. Guest seconds 147–158 averaged 59.21 FPS at 98.71% speed at 2×, including a dip to 54 FPS. The dialogue also resumed from slot 5.

Restored slot 2 at the logo in a new page. The CPU movie display and the 3D renderer use separate frame counters. The GE counter stayed idle while the movie and display threads progressed. The menu reappeared with the new character available on the test Memory Stick. No skip was required.

## Limits

Óscar looked very dark in the first close-up. The same shading appeared with precise blending enabled. His draws had zero material ambient and emissive RGB and four point lights with quadratic falloff. The player character also had emissive color and directional lights. The attenuation formula matches PPSSPP's `GPU/Common/VertexShaderGenerator.cpp` at cde820ca. Without a matching reference capture I cannot attribute this to an emulation error. I left the lighting unchanged.

Moved the disc to `ingame` based on input and progression at the garage. No emulator code changed or automated tests were added in this verification. Later scenes and a full playthrough remain unchecked.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
