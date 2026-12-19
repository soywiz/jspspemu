# Enable player workers on the local port and verify hosting options

## Problem

Tekken showed around 40 FPS on `http://localhost:8001/`. The existing raw esbuild server served the player without cross-origin isolation, so Developer tools showed that workers were unavailable. Fast VFPU, fast 16-bit blending, and lazy framebuffer readback were already enabled.

## Change

The normal development command already adds COOP and COEP through a proxy. The internal esbuild server could select the same port before that proxy started. It now requests an ephemeral loopback port, leaving the configured port for the proxy. The local server on port 8001 was restarted with `PORT=8001 pnpm serve`.

The static output includes `dist/_headers` for Cloudflare Pages. The public domain currently serves GitHub Pages through Cloudflare and did not return either isolation header when checked. Cloudflare can add them to responses for this hostname using a Response Header Transform Rule while GitHub Pages remains the origin. A Cloudflare Pages deployment can apply the static file instead. [Cloudflare response header rules](https://developers.cloudflare.com/rules/transform/response-header-modification/) · [Cloudflare Pages headers](https://developers.cloudflare.com/pages/configuration/headers/)

## Verification

- The new server test reproduced `EADDRINUSE` before the fix. After the fix, the test received both isolation headers on the HTML and both worker scripts. All 253 emulator unit tests passed as well.
- Chrome loaded the page on port 8001 and Developer tools showed that the CPU and GE run in separate workers. The saved experimental Wasm backend and the fast options were retained.
- Tested `coi-serviceworker` 0.1.7 from the npm registry on a separate local origin without isolation headers. Chrome registered the service worker and reloaded once. The Sprite Sample then ran at 60 FPS with both workers, and its saved state loaded after a refresh. This is a viable fallback for GitHub Pages. Its first visit adds a reload and the service worker intercepts requests in its scope. The prototype was confined to the test origin. [coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)

## Prompts

1. `por cierto, yo estoy abriendo [http://localhost:8001/](http://localhost:8001/) y ahí solo me da 40 y pico fps, está habilitado los workers y las otras optimizaciones por defecto?`
2. `puedes hacer que pnpm serve sirva las cabeceras? desde jspspemu.soywiz.com podremos enviar esas cabeceras? (github pages o cloudflare pages)`
3. `y si usamos esto? [https://github.com/gzuidhof/coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker)`
