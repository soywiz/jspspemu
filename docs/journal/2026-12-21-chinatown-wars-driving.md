# Chinatown Wars reaches the first drive

## Problem

The night lighting test ended on foot. It did not establish that the first interaction in a vehicle worked or that the game sustained its normal cadence there.

## Verification

Loaded the European release after the light pass fix. Repeated shoulder inputs broke the submerged car window. Whole stick circles and discrete keyboard directions did not reliably turn the ignition. Sweeping the analog stick through the partial arc marked by the on-screen arrow started the car. Opened and dismissed the PDA, saved in the car, then accelerated.

With JavaScript, the two workers, 4× rendering and interpolation disabled, the emulator produced 190 frames in 6.500 seconds (29.23 FPS). Guest time advanced 6477 ms in 6507 ms of wall time. No GPU readbacks were recorded. A second cold launch without instrumentation restored the driving slot, turned the car and showed 30 FPS. Moved the local copy to `ingame`.

## Limits

The car hit a wall during the timed run. Longer trips through traffic still need checking. A separate nine-second silent output test delivered 421 active callbacks with one dropped packet. That does not establish audible quality.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> al final el objetivo es que arranquen todos los juegos del catálogo de psp

> y idealmente que vayan bien, a resoluciones 4x, y a velocidades originales

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
