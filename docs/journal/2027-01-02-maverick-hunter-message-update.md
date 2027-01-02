# Complete PSP message dialogs on the guest update

## Problem

The European release of Mega Man Maverick Hunter X (`ULES00251`) stayed black after its autosave notice in Chrome. Both Wasm and the interpreter reproduced it. The game had already polled the dialog as running when the browser accepted the answer. It then received `INVALID_STATUS` from its next update because the host callback had immediately changed the guest dialog status. The game took a fallback path that attempted to start another utility dialog while the previous one still needed shutdown.

Allowing a new utility to replace a completed legacy prompt made the first storage check run but led to a loop between the create-data and continue-without-data prompts. The release needed its normal update and shutdown sequence. PPSSPP advances the message from its guest update routine, and Jpcsp processes visible dialog input through its update handler. [PPSSPP message update](https://github.com/hrydgard/ppsspp/blob/2e97ea119f2024929a3359d180b96dd1149feccb/Core/Dialog/PSPMsgDialog.cpp) · [Jpcsp utility dialogs](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceUtility.java)

## Change and verification

The browser now latches the selected button in the existing dialog state. The next guest `sceUtilityMsgDialogUpdate` writes the button to guest memory and completes the dialog. A guest abort before that update still takes the existing abort path. Legacy and newer parameter sizes retain their button output rules.

- The updated regression fails against the old implementation because a status poll immediately after the answer returns finished. It passes with a running status and the original guest buffer until the next update. A second case verifies an abort after the browser answers.
- The build, TypeScript check, 1,835 unit checks, 15 local server and player checks, and Wasm fixtures for `utility/dialog/status`, `utility/msgdialog/abort`, `utility/msgdialog/dialog` and `utility/msgdialog/workshare` passed.
- Starting the local disc in a fresh Chrome context, accepting both prompts, and observing the guest calls confirmed both message shutdowns and a successful mode-3 system-data creation. The title then reached its main menu. The trace recorded zero JavaScript dynarec compilations and zero Wasm failures.

## Execution metadata

- Date: 2027-01-02 (CET)
- Provider: OpenAI Codex
- Model: Unavailable (not exposed by runtime)
