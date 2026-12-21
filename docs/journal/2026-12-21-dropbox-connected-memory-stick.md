# Keep signed-in saves separate from local progress

## Problem

The Memory Stick browser in Chrome showed three files under ULJM050110000. Its merged directory could not tell us which device had provided them. With two separate Chrome profiles, starting Puzzle Bobble Pocket on both and exiting Option on the phone published DATA.BIN (56 bytes), ICON0.PNG (22,043 bytes) and PARAM.SFO (4,912 bytes). Data Load in the already running desktop game made zero new network requests. Its initial listing stayed in memory. The old player could also silently select a local file when a remote read failed.

## Change

Only the connected account's directory listing and its unconfirmed writes populate SAVEDATA and SAVESTATES. Keep local-only files intact. Compound IndexedDB keys separate pending writes by account and case-insensitive path. Remove the staged bytes and marker together after acknowledgement, only if the write stamp still matches. Skip the recent-file cache for cloud saves. Recheck metadata on game launch, Memory Stick browsing, reconnect, foregrounding, state menu access and F3. Group file lookups in a short burst. Refresh the running CPU worker's slot list. Show upload progress, failure, the last confirmed sync time and an explicit sync action.

## Verification

The local-leak and failed-read tests both failed before isolation. The intermediate build passed 567 unit tests, 11 server checks, 33 PSP I/O and savedata cases and the browser database upgrade checks. With simulated Dropbox responses in Chrome, Data Load fetched all three files. A separate boot with conflicting local data showed only the connected files. Signing out revealed the original local files, including a local-only test file. Lights loaded a newly published F2 state in a second profile with F3. A simulated HTTP 503 kept one queued state readable. Reconnection cleared both temporary records after uploading it.

## Limits

The account inspection was read-only. The transfer tests used isolated profiles and a simulated service. These checks preceded the switch to ordinary Dropbox files documented separately. A game that only reads its progress at startup needs to reopen it to use new data.

## Screenshots

Desktop Lights state menu after the other profile saved slot 1. The launcher now enables Load without a page reload.

![Before, Spanish state picker at 1280 × 720](./images/2026-12-21-dropbox-connected-memory-stick/slots-before.png)

![After, Spanish state picker at 1280 × 720](./images/2026-12-21-dropbox-connected-memory-stick/slots-after.png)

The same 390 × 844 phone profile after the upload, with the time and manual sync control.

![Before, Spanish Dropbox settings](./images/2026-12-21-dropbox-connected-memory-stick/status-before.png)

![After, Spanish Dropbox settings](./images/2026-12-21-dropbox-connected-memory-stick/status-after.png)

## Prompts

> he guardado en el móvil un juego con dropbox, y lo he abierto en el ordenador también con dropbox iniciado y no ha funcionado

> Desde el menú del juego

> No aparecía la partida

> puzzle bubble

> en chrome

> en chrome tengo la sesión iniciada

> porque al abrirlo no se han cargado y se han usado los locales

> igual si tenemos dropbox iniciado, debería ser puramente en dropbox sin cache local? excepto para guardar si no hay conexión o falla?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
