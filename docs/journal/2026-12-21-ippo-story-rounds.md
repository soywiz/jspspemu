# Verify story sparring in Hajime no Ippo Portable

## Check

The earlier [Exhibition run](./2026-12-20-ippo-indexed-meshes.md) did not establish how the Japanese story route handled a cold restore. Booted ULJS00125 in Chrome at 4× with both workers, selected Normal and started sparring with Miyata. Saved the referee in slot 1, the ring in slot 2 and a paused exchange in slot 3. Reopened the disc after [the load-time fix](./2026-12-21-linked-integer-unpacking.md). Restored the first and third slots and resumed with Circle.

## Evidence and limits

The resumed fight presented all 268 requested frames in 9.01 s with 536 vblanks and no readbacks. Ippo fell to the canvas. The round report counted 20 punches thrown and 3 landed. Continued past the report. During the next round the player requested 336 frames in 11.20 s and the GPU presented 360 frames in a separate 12.01 s interval, again without readbacks.

Heard the punch effects in the gym. One short and one empty callback occurred on each active channel around the knockdown capture. The next nine-second sample had 422 full callbacks per channel without a gap. Moved this disc from `ingame` to `perfect` for the tested route. Native profile persistence and later opponents remain unverified. No emulator code changed in this check.

## Screenshots

Slot 3 paused on the same punch before and after reopening the disc. The highlighted action resumes the match.

![Before, the paused gym exchange with Resume selected](./images/2026-12-21-ippo-story-rounds/before.png)

![After, the paused gym exchange with Resume selected](./images/2026-12-21-ippo-story-rounds/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
