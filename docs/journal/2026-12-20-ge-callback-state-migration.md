# Load GE callback IDs saved before zero-based allocation

## Problem

While retesting Gran Turismo, both a main-menu state and a race selection state failed to load. The GE could use an older UidCollection in memory, but the persistent decoder checked the saved prototype against the new launch’s Map first. The original test assigned a collection directly and skipped this check. The failure occurred before the render scale affected the game.

## Change

Translate the saved GE callback container at the GPU callback path to Map entries before binding objects. Keep the guest IDs and references. Check the paths of both child containers and remove their obsolete bindings. The original map stays untouched until restore. New states keep the existing format.

## Verification

- A regression that actually serializes the former layout failed with Invalid or incompatible save state before the change. It now restores the old registration, fills slot zero and reloads a second save.
- The build, 455 unit tests, both server checks, 11 GE autotests and six media persistence tests passed.
- In Chrome, old Gran Turismo slots 2 and 3 opened in the Spanish main menu and English race confirmation respectively. Resaving the former to slot 4, moving right to Ad Hoc and loading slot 4 returned to the original selection.

## Remaining risk

This migration covers the previous GE callback layout. Other prototype mismatches still stop decoding. The separate race loading stall also occurs on a fresh boot.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al intentar entrar en una carrrera lleva más de 1 minuto así y no avanza

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
