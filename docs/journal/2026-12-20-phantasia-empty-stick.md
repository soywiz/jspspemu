# Phantasia selects Continue with an empty Memory Stick in both emulators

## Question

Does jspspemu tell the game there is a save when the card is empty? Test the English v1.2 disc (ULJS00293, Tales of Phantasia Cross Edition) in PPSSPP 1.20.4 and jspspemu. Use a fresh Memory Stick in each emulator. Skip the intro with Start, open the menu, and press Circle without directional input.

## Verification

| Observation | PPSSPP 1.20.4 | jspspemu |
| --- | --- | --- |
| Initial LIST (11), ULJS00293-P* | 0 files, capacity 99 | 0 files, capacity 99 |
| Next request | SIZES (8) | SIZES (8) |
| Confirm without changing the selection | LISTLOAD (4) | LISTLOAD (4) |

PPSSPP's log showed the zero-file search at 13:41:805 and LISTLOAD at 16:13:767 (minutes, seconds and milliseconds within the hour). The temporary PSP/SAVEDATA directory was empty before and after the test. The debugger could not capture the Vulkan output and two attempts terminated unexpectedly. The successful run used the savedata requests to identify which option the game accepted. The reference process also exited abnormally on shutdown after the observations had been recorded.

![Continue highlighted on the jspspemu title screen with empty storage](images/2026-12-20-phantasia-empty-stick/title.png)

In jspspemu, [the load dialog](2026-12-20-savedata-picker.md) reports no data. Up and Circle on the title menu select New Game, which reaches name entry and the first dialogue. The earlier bug was a hidden selection and a missing load dialog. Changing the default selection would depart from the reference. No per-game override was added.

## Limits

This verifies the tested disc against one PPSSPP version. It does not establish a default for other translations, revisions or original hardware.

## Prompts

> Sale continue en vez de new game no?

> Eso es lo que hace ppsspp? Queremos hacer lo mismo que se haga allí

> Las correccciones que haces las haces por juegos comprobando el id del juego o son mejoras genéricas para todos los juegos?

> Arreglaste lo de continuar en sticks vacías en phantasia?

## Execution metadata

- Date — 2026-12-20
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
