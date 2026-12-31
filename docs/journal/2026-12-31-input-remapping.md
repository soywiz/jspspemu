# Remap keyboard and gamepad controls from Settings

## Change

The Button mapping dialog now captures a keyboard key, gamepad button or stick direction for each game action. Keyboard and gamepad assignments are stored independently in the browser. Reusing an assigned input swaps the two actions. Each assignment can be cleared, and the dialog can restore the defaults. The launcher retains its standard navigation controls so the editor remains reachable with a custom map.

Quick save and quick load invoke the existing snapshot actions for the selected slot. Their on-screen shortcut hints follow the assignments. F2 and F3 remain the initial keyboard bindings. No gamepad input is assigned to snapshots by default. Gameplay input uses the same mapping in worker and main-thread sessions. PSP system dialogs honor the mapped controls while preserving native text entry and Enter, Escape and arrow navigation.

![Previous read-only button mapping](images/2026-12-31-input-remapping/before.png)

![Editable keyboard and gamepad assignments](images/2026-12-31-input-remapping/after.png)

The same Button mapping screen on the iPhone 15 Pro viewport before and after the change. The two input columns now open assignment capture, with the reset and return actions kept below the scroll area.

## Verification

- The web build, 1,799 unit tests and 14 local server tests passed. The added unit tests verify conflicts, independent devices, cleared assignments, malformed preferences and axis sampling.
- Ran the Lights demo with the shared worker in WebKit using an iPhone profile, split workers in Chrome using an Android profile, and the main-thread architecture in desktop Chrome. The emulator received the remapped PSP button in each configuration. Real snapshot saves and loads from both input sources completed in the selected slot. The worker tests also verified the exact sequence of four snapshot requests and that holding a button did not repeat the operation.
- The browser checks covered resetting defaults, removing an assignment, reopening saved mappings after reload, routing the assigned Home button without immediately resuming, confirming a PSP system dialog with the new Cross key, and preserving automatic hiding of mobile touch controls. The iPhone and Android checks used emulated input and viewports on macOS.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
