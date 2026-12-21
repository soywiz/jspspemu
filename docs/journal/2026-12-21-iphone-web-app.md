# Install the player from iPhone Safari

## Problem

The iPhone 17 Pro simulator reproduced the J placeholder and the long page title in Safari's Add to Home Screen sheet. On the previous public build, the touch icon URL returned HTML with a 200 status. The standalone app needed its own metadata and artwork independent of the current game.

## Change

Provide a scoped standalone manifest, iOS metadata, a short launcher title and opaque 180, 192 and 512 pixel icons exported from the existing controller mark. Keep room for platform icon masks. Resolve the start URL relative to the launcher, without a game fragment. Version the manifest, touch icon and service worker with the Cloudflare release.

The service worker caches a fixed list of player files, both workers, the catalog, the video decoder and the small Lights demo. It checks for a new launcher online and keeps local development network-first. Dropbox, OAuth responses, Memory Stick data and user game requests are outside the list. Only caches for this player scope are retired.

## Verification

The metadata tests failed before the change. The build, 555 unit tests and nine web tests passed. A temporary persistent Chrome profile reported no manifest or installability errors. Offline reopening retained cross-origin isolation, listed 57 demos and ran Lights at 60 FPS using the workers. The first private Chrome check reported an incognito installation restriction. A normal disposable profile verified installability.

Initially only the launcher reopened offline. Reloading a game link kept the URL fragment in the worker's request and missed the exact match. Removing only the fragment from the lookup key fixed the failure and retained the query-string exclusions. A regression test covers this distinction and the sample's HEAD and range requests.

## Limits

Other demos and streamed games still need a network connection. Storage availability and eviction are browser controlled. iOS checks used a software simulator.

## Screenshots

Safari on the same simulated iPhone 17 Pro with iOS 26.5, Spanish locale and the public launcher open. The old build shows a letter and the page title. The deployed update shows the controller and jspspemu. Adding this web app and tapping the icon opened the standalone launcher.

![Before, Safari Add to Home Screen sheet](./images/2026-12-21-iphone-web-app/before.png)

![After, Safari Add to Home Screen sheet](./images/2026-12-21-iphone-web-app/after.png)

## Prompts

> haz que sea una pwa / app instalable que le pueda dar a añadir a inicio desde safari iphone

> no está saliendo el icono y sale el nombre largo

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
