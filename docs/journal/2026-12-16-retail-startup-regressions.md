# Retail startup regressions across disc loading and presentation

## Problem

The reports covered a Disney disc rejected by the executable loader, broken intro text and a black screen in God of War, and failed startup in FIFA 14, Naruto Shippuden, and Grand Theft Auto: Vice City Stories. Vice City Stories logged an unknown branch target in the JavaScript recompiler.

## Changes and investigation

- The Disney-Pixar Toy Story 3 traces preserve the unknown-format failure and an after-run. The boot diagnosis was kept separate from graphics and from the later pass over the no-boot folder.
- God of War exposed separate triangle-fan boundaries, long GE lists, and the distinction between an offscreen render target and the buffer the PSP actually presents. The fixes are `0e6ef5e`, `c27f46e`, and `0b39550`. Reaching the main menu led to a separate performance and gameplay investigation.
- The FIFA and Naruto investigation window covered sector-oriented bare UMD reads, packed ELF relocations, authenticated file I/O, and the executable's declared startup stack size (`d0b0dc7`, `59c161a`, `4e71634`, and `4477360`). Browser captures record intermediate and later startup frames on both CPU backends.
- Vice City Stories exposed direct branches into PSP delay slots and unreachable branch targets when chopping compiled regions. The related fixes are `5cc416c` and `8452912`. A separate change waits until the host renderer has finished before reporting a GE list complete (`3fabd19`).

## Verification

Work was checked at successive milestones such as valid executable load, title or menu, and actual frame presentation. The archived runs do not establish end-to-end play for every title and backend.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
