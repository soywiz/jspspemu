# Put Cancel on the left in launcher confirmations

## Problem

The Close current game dialog put Accept on the left, while the user expected Cancel first and Accept on the right.

## Change

Reorder the buttons in the shared launcher confirmation form. Cancel keeps autofocus. DOM, keyboard and directional navigation order agree with the visible controls. In-game PSP dialogs keep their original ordering.

## Verification

The new order assertion failed on the old form. All eleven web tests passed after the change. With Lights Sample running in mobile Chromium, Cancel moved from x=201 to x=29. Enter kept the game open, and reopening the dialog followed by Right and Enter closed the game.

## Limits

Other launcher actions using this same form, including file removal, share the new ordering.

## Screenshots

Close current game with Lights Sample in a 390 × 844 Spanish launcher. The focused choice stays on Cancel.

![Before, close-game confirmation](./images/2026-12-21-launcher-confirmation-order/before.png)

![After, close-game confirmation](./images/2026-12-21-launcher-confirmation-order/after.png)

## Prompts

> en el popup de cerrar juego sale aceptar a la izquierda y cancelar a la derecha, quiero que sea al revés, aceptar a la derecha cancelar a la izquierda

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
