# Check both play modes and story saves in Bomberman Land

## Question

The [earlier solo battle](2026-12-19-shared-triangle-edges.md) covered combat through the results screen at 2×. The European release (ULES00959) has a separate story engine and stores progress separately from the initial system data.

## Verification

- Started the disc in the isolated Chrome player on build `d5dd5894` at 4×. Created system data, played through the Spanish opening, airport and island scenes, entered a name and moved north from Estatua bomba to Puerta de zona.
- The map presented 125 frames in 4.152 seconds at 1920×1088, with 249 vblanks. Music was present in all 89 sampled packets on channel 1. Effects were intermittent on channel 2.
- Saved at the gate using Triangle, Guardar/Salir and the first of eight slots. Restored a separate title state and played a solo match against three opponents. Active movement and bomb placement gave 276 frames in 4.601 seconds with 276 vblanks. Both channels carried audio.
- Booted the disc again without instrumentation. The title read the 5,100-byte system file in `ULES0095900`. Continuar loaded the 8,964-byte story file in `ULES009590000` and returned to the gate with 1,000 coins. Loaded emulator slot 2 separately and walked south to Embarcación.

## Scope

The counter dipped during loading and recovered for gameplay. Moved the local disc from `ingame` to `perfect` based on these checks. Later attractions and multiplayer remain unverified. No emulator change was needed.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
