# Identify the running JSPspEmu build in the footer

## Problem

The lower right corner repeated the format list from About. The small label beside the name showed only a deployment hash, or dev in a local build. The original HTML tests failed the new brand and footer checks.

## Change

Both esbuild entry points now embed the Cloudflare commit or the local Git HEAD and the UTC build date in the bundle. This survives an offline launch. The footer shows eight hexadecimal digits and the date, stacked on phones. The full commit is available in the tooltip. Source archives without a Git revision fall back to dev. About still lists the formats.

The menu, page title, game titles on both player paths, Apple web app title and manifest use JSPspEmu. Storage names, PWA identity, URLs and account keys stay unchanged.

## Verification

The build, 555 unit tests and 11 web tests passed. Checked Spanish at 320, 390, 844 and 1280 CSS pixels. The Back button and version have separate bounds in each layout. A temporary Chrome profile found no installation errors, cached 13 resources, then loaded the menu offline and ran Lights Sample at 57 FPS with the new title.

## Limits

Local builds report the revision at server startup or bundle creation. Uncommitted edits are not part of that hash. The running app rechecks the launcher on a fresh online navigation. Resuming a suspended page can keep the earlier build until About → Update emulator reloads it. Existing Home Screen labels may be user-edited.

## Screenshots

Games at 1280 × 720 with reduced motion. The footer identifies the test build from the parent commit.

![Before, desktop version label](./images/2026-12-21-launcher-build-footer/before.png)

![After, desktop version label](./images/2026-12-21-launcher-build-footer/after.png)

The same selected item at 390 × 844. The date sits below the revision and the clock reflects capture time.

![Before, portrait version label](./images/2026-12-21-launcher-build-footer/portrait-before.png)

![After, portrait version label](./images/2026-12-21-launcher-build-footer/portrait-after.png)

## Prompts

> en vez de los formatos soportados abajo a la derecha, pon la versión del emulador. Igual puedes poner el sha1 de git acortado y la fecha de build o algo así para identificarlo

> igual en el título podemos usar JSPspEmu en vez de jspspemu

> la versión que tengo instalada en el iphone, se autoactualizará? es automático o deberíamos añadir un botón para actualizar si es una wpa?

> pwa*

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
