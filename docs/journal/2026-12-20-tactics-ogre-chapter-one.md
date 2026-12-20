# Verify the first playable map in Tactics Ogre (Japan)

## Investigation

Starting a new game with the default name, answering the cards and skipping the remainder of the opening movie reached Chapter I. Japanese character names, dialogue, portraits and the turn tutorial rendered legibly. The first cursor movement only inspected a tile. Selecting Denam first, choosing Move, pressing Down and confirming with Circle moved him down one level. Ending the turn passed control to the next unit.

## Measurements and limits

Chrome with both workers and 2× rendering presented 255 frames in 4.252 seconds at Catiua's dialogue and 306 in 5.104 seconds with the movement range visible. Both held 60 FPS. The GE still copied 48 rows of 192 bytes from alternating display pages at (432, 224) to RAM at `0x08b09780`. This accounts for a full synchronous snapshot read each frame. [PPSSPP skips this particular readback](https://github.com/hrydgard/ppsspp/blob/cde820ca0632f70551369189e8f29146da5858c1/GPU/Common/FramebufferManagerCommon.cpp#L3231-L3235) for selected titles. The transfer stayed enabled here to preserve RAM contents. Later battles and long sessions still need review. The title is classified as playable in game.

## Gameplay checks

![Japanese dialogue on the first map](./images/2026-12-20-tactics-ogre-chapter-one/ogre-fight.png)

![Denam and the movement range](./images/2026-12-20-tactics-ogre-chapter-one/ogre-tutorial-battle.png)

![Commands after moving down one level](./images/2026-12-20-tactics-ogre-chapter-one/ogre-unit2.png)

![Canopus on the next turn](./images/2026-12-20-tactics-ogre-chapter-one/ogre-finish.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
