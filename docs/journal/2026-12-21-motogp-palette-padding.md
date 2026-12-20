# Avoid downloading MotoGP's framebuffer for distant palettes

## Reproduction and diagnosis

MotoGP (UCES00373) created a new profile with the default free space and read the 16,144-byte DATA.BIN after restarting. I chose Arcade, Normal, a Yamaha and Jerez. The game used sceDmacMemcpy to copy 278,528 bytes from 0x04000000 to 0x089ca400 for display. Because it scans out of RAM, the benchmark counts distinct 2D canvas updates. Counting WebGPU presentations alone would report zero.

The [Ridge Racer fix](./2026-12-20-ridge-racer-lcd-padding.md) tracked clean row suffixes only on pages previously displayed from VRAM. A fresh worker restoring slot 1 had no such history. Each 64-byte CLUT load near column 480 could force a full download. A cold start retained the address from the menus but an overlay near the top extended past 480 and invalidated the entire column.

## Change

The WebGPU framebuffer records the end of the last row that might write beyond the LCD width. On 512-wide, 272-row pages or known display pages, read-only palette loads below that boundary can use the coherent RAM suffix. Replacement snapshots inherit the older dirty boundary. Overlapping owners, cross-row reads, wider writes and mutable accesses still synchronize. The complete GPU image remains available for sampling and the explicit display DMA still reads all bytes.

## Verification and limits

- The Deno regression failed separately for a clean offscreen page and for a palette below a wider HUD draw. It also checks a palette inside the wider draw after a narrower follow-up. Five partial framebuffer fixtures initially lacked display history. The final guard checks for at least one potentially clean suffix row before considering display history.
- Build, 467 unit checks, both player/server checks, all 53 standalone WebGPU cases and 31 PSP cases passed.
- From the same slot 1, holding Cross for 5.1 s on the straight gave 89 distinct canvas frames before and 172 after (17.4 to 33.7 FPS). Canvas readbacks fell from 516 to 173. A second trace found only the display DMA.
- The signs and grandstands still have color artifacts. Slot 2 at bike selection froze after restore both with this change and with freshly bundled workers from 9e2b22f1. I confirmed the earlier renderer by its colorRight field. Both restored the same queued scheduler flag and stopped at vblank 2465. These require separate investigation.

## Screenshots

Chrome, 4× internal rendering, same Jerez slot 1 and throttle input. The game scans out the native resolution copy in RAM. The faster run travels farther during the same wall time.

![Before, MotoGP on the Jerez start straight](./images/2026-12-21-motogp-palette-padding/before.png)

![After, MotoGP on the Jerez start straight](./images/2026-12-21-motogp-palette-padding/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
