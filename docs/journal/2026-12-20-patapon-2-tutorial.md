# Patapon 2 reaches the rhythm tutorial after a fresh start and a restore

## Problem

The European release was still classified as a boot failure. The [first game's movie refill issue](2026-12-19-mpeg-split-sector-refill.md) made the introduction worth testing independently of the title screen.

## Verification

Started the player built at `849889d5` with an isolated Memory Stick. Created system data, chose New Game and saved slot 2 during the ship sequence. Restoring it in a new page resumed the story at “As the ship neared completion…”. The book animation continued at 30 FPS. The quill followed directional input and accepted the oath with Cross.

Created Kamipon on Easy, saved to the Memory Stick and entered Kamipon's Return. The beach tutorial accepted four Circle beats about half a second apart. I saved slot 4 during the tutorial and advanced to the rescue dialogue. After restoring slot 4 in the instrumented build with the pipeline experiment disabled, the beats again advanced the tutorial to PATA PATA PATA PON at 30 FPS.

Moved the local disc from `0. no-boot` to `ingame` without replacing any files. I could not reproduce a boot hang or attribute the earlier classification to a particular fix. This was a browser verification only, with no code change or new automated test. Later missions and timing at higher difficulty remain untested.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
