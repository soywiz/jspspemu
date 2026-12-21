# Let the GE worker distinguish a real stall from a pending reply

## Problem

Jeanne d'Arc (US, UCUS98700) could display the same cathedral image indefinitely at a reported 40 FPS. A half-second trace counted 20 presentations while the list index remained 57 and the renderer issued no new draws. Alternating the two valid display addresses masked the failure.

## Investigation and change

A cold trace showed seven successful guest releases of sceGeDrawSync in the first 622 vblanks. At vblank 86, re-enqueueing 0x48a3e040 returned 0x80000021 (busy). Both updates to the previous list then returned 0x80000020. In a longer run the caller kept updating an invalid ID. The client had treated any list that ever had a stall address as a guest wait, even after the caller advanced the stall beyond FINISH. A periodic release could resume it while the renderer still owned the buffer.

In src/emu/ge_list_client.ts start draw sync as a host wait. The existing worker waitNeedsGuest reply yields back to the guest scheduler when a list actually needs another thread to advance it. Remove the historical ID set. Explicit list sync, duplicate checks and the guest's right to release real kernel waits are unchanged. PPSSPP cde820ca0632f70551369189e8f29146da5858c1 checks outstanding draw time in GPU/GPUCommon.cpp. Jpcsp 00ac4d6daedd89c0492093ae83fb0d3d819af414 checks the last outstanding list in sceGe_user.java.

## Verification and limits

The new test failed on the old client. It exercises both orders of the stall update and draw wait, reusing the list address. Build, 525 unit tests, four server checks and 21 GE, SIGNAL and thread release cases passed. In Chrome with both workers the experimental and rebuilt paths reached the village after accepting the title and starting a game. The rebuilt trace had no draw releases or GE errors over 2,795 vblanks. The 3D actors were missing above their shadows. Movie waits also showed releases. Investigate both before classifying this game. Watch other games that rely on concurrent guest threads during long GPU workloads.

## Screenshots

Cold US disc at 4× in Chrome, no input through the title. The original stalls during the camera move. The fixed camera continues to the logo and input prompt, so the two frames differ in timing.

![Before, Jeanne d’Arc cathedral and title animation](./images/2026-12-21-jeanne-remote-draw-sync/before.png)

![After, Jeanne d’Arc cathedral and title animation](./images/2026-12-21-jeanne-remote-draw-sync/after.png)

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> jeanne d'arc no arranca

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
