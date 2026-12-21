# Keep launcher assets together across Pages deployments

## Problem

The public launcher at `jspspemu.soywiz.com` showed a black rectangle. Chrome reproduced both errors in the screenshot. The old script tried to attach a handler to the removed fullscreen header and update the removed demo selection label.

## Investigation

The HTML on the custom domain and the Pages project matched the checkout. The custom domain returned cache hits with GitHub origin headers and a four-hour lifetime for `app.js` and `app.css`. The unversioned script was 3,748,216 bytes while Pages served 4,031,113. A fresh query string on each asset returned byte-for-byte matches to Pages. Reloading only the HTML could still retrieve both obsolete assets.

## Change

Stamp the stylesheet and script URLs with [Cloudflare's build revision](https://developers.cloudflare.com/pages/configuration/build-configuration/#environment-variables) in the Pages checkout. The demo catalog and both worker paths use the same revision from the script. Local URLs, game hashes and launch options keep their existing behavior. No DNS, cache purge or hosting settings changed.

## Verification and limits

- Regression checks failed on the original CSS and worker URLs. Build, 546 unit tests and five launcher and server tests passed.
- Ran asset preparation in a separate directory with a Pages commit ID. Chrome loaded that HTML with stale responses available for the unversioned URLs. The menu opened without either exception. The Lights demo ran at 60 FPS with WebGPU and two versioned workers.
- Already open tabs need to reload the HTML. The revision key relies on the CDN distinguishing query strings, as verified on this domain.

## Screenshots

Same Chrome viewport at 1433 × 720, Spanish interface, no game selected. The first capture shows the live mixed versions. The second uses the prepared HTML locally with the same old assets at their original URLs.

![Before, launcher after switching hosting providers](./images/2026-12-21-cloudflare-player-assets/before.png)

![After, launcher after switching hosting providers](./images/2026-12-21-cloudflare-player-assets/after.png)

## Prompts

> quita github pages porque ya estamos deployando con cloudflare pages

> Me ocupo yo del DNS, quita solo el despliegue de la CI

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
