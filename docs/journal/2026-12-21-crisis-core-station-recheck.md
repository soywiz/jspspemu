# Crisis Core at 4× through the first battle

## Problem

The [earlier stall update check](./2026-12-19-crisis-core-stall-updates.md) covered the station at 2×. Check the current default resolution, movie transitions, sustained combat and restoring the game in a new player.

## Verification

- Cold booted ULES01048 with both workers in Chrome. After the [empty load list](./2026-12-21-crisis-core-empty-stick.md), returned to the title. The first attempt to start a new game left the title movie playing. Called the menu with Start, selected Nueva partida and confirmed Modo Normal.
- Paused and resumed the opening train video with Start. A 9.805-second section produced 295 distinct changes without alternating frames. In another 35-second section the active channel supplied every one of 1,640 output blocks. The game reached the station tutorial with Spanish instructions.
- Moved left in the fight. WebGPU presented 204 frames in 6.804 seconds at 1920 × 1088, with no canvas readbacks. Repeated attacks over 18.902 seconds yielded 566 frames, 1,132 vblanks and 18.901 seconds of emulated time. All 844 active audio callbacks in an 18-second sample filled without drops. Checked target switches, hit numbers, the spinning portraits, healing and the phone conversation after winning the fight.
- Saved the title movie in slot 1, the tutorial in slot 2 and the active battle in slot 3. Started from disc without probes. Restored slot 1, brought back the menu over the moving video, loaded slot 3 and attacked again. The HUD, damage and target continued updating at 30 FPS.

## Classification and limits

Moved the local disc from `ingame` to `perfect` for this route. No additional emulator change was needed. This pass did not reach a native save point or test later missions.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
