# Maplus offline map verification

## Verification

MAPLUS Portable Navi (Japan, GPS Receiver Doukonban) reached its title screen on `2d56785f` in Chrome on localhost. Dismissing the unresolved `sceUsbBus_driver.sceUsbbdRegister` notification let the application proceed to its Memory Stick dialog. Declining system-data creation sent it back to the Memory Stick check. Creating system data in the isolated browser profile completed successfully. After accepting the navigation warning with Circle, the application displayed the Tokyo map.

Holding Right panned the map from the Tokyo Station area toward Nihonbashi, and the longitude display changed accordingly. With the JavaScript backend and WebGPU at 4× internal scale, the emulator presented 271 frames and advanced 4.519 seconds of guest time over 4.511 seconds of wall time while panning.

Moved the local disc image from `@untested` to `ingame`. The unresolved USB startup call and the disconnected receiver icon remain. Route calculation and live positioning were outside this verification.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
