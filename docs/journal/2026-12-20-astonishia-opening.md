# Verify the first two battles in Astonishia Story

## Question

The European release was filed under `2. hangs-ingame` without a recorded trigger. Check for a stall during normal play and when resuming combat from a save state.

## Verification

- Started a new game on the production build at `505a5e84`. The guard at the south exit refused passage before the ceremony. Walking north to the plaza advanced the story and started the first battle.
- Played through the encounter with movement, sword attacks, enemy turns and the results tally. Returned to the overworld. The player generally reported 59–60 FPS in combat. Brief readings of 24 during the tally and 18 on the next loading screen recovered.
- Reloaded an isolated slot 3 from Lloyd's opening turn in a fresh session and moved him south. Reloaded slot 4 during the experience tally, reached the rewards, returned to the overworld, walked east into another battle and opened the command menu at 60 FPS. The second battle still accepted movement.

## Outcome and limits

Moved the local disc to `ingame` based on these checks. No code change was necessary. Neither path reproduced a hang in the opening. The original cause is unknown, and later encounters and older saves remain unverified.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
