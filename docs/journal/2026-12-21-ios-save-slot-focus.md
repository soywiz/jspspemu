# Open the save state dialog without opening the slot picker

## Problem

The slot selector was the first enabled form control. When the toolbar button opened the modal, Safari moved focus directly to that selector and immediately opened its picker over Save and Load.

## Change

Give the Back button autofocus in the dialog markup. This makes the initial focus decision during showModal(), before Safari can open the picker. It also avoids making an accidental confirmation overwrite a save.

## Verification

A new regression check failed on the old markup. Afterward the build, 555 unit tests and ten web tests passed. Chromium running Lights Sample opened the modal twice with Back focused, reached the slot selector using Down, and retained slot 3. In the iPhone 17 Pro simulator, Safari reproduced the open picker before the fix and left the actions visible afterward.

## Limits

Safari in this simulator reported WebGPU unavailable when booting the demo. To exercise native iOS focus handling, a local test fixture exposed the real toolbar and enabled its state controls with the same markup and player script, without launching a game. The screenshots use that fixture.

## Screenshots

The same single tap on the state button in iOS 26.5 Safari. The picker now opens only when the user chooses the slot field.

![Before, save state actions immediately after opening the dialog](./images/2026-12-21-ios-save-slot-focus/before.png)

![After, save state actions immediately after opening the dialog](./images/2026-12-21-ios-save-slot-focus/after.png)

## Prompts

> cuando pulso el botón de estados de guardado se abre automáticamente el dropdown de elegir ranura; no debería ser así

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
