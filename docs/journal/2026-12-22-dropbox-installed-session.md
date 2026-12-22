# Restore Dropbox access after closing the installed player

## Problem

The launcher stored a short-lived Dropbox token in sessionStorage. Closing the browser discarded the only credential. Reopening the same Chrome profile showed the login button and made zero directory requests, even before the access token would have expired. Persisting that token alone would still require login after expiry.

## Change

The PKCE authorization request now asks for offline access with the existing file scopes. The one-time state and verifier stay in the redirecting tab. The player keeps the account and renewable grant in a dedicated IndexedDB database, outside the Memory Stick, its logs and the player cache. The game and the file browser wait for this local lookup before choosing a save mirror. The upload queue still belongs to the original Dropbox account.

Renew shortly before expiry, share an in-flight renewal across callers and retry a rejected access token once. A failed connection keeps the grant for a later retry. An invalid refresh grant or explicit logout clears it. An IndexedDB transaction checks ownership before applying a refresh so another window cannot undo logout. See the [Dropbox authorization guide](https://developers.dropbox.com/oauth-guide).

## Verification

With simulated Dropbox responses, I signed in and fully closed and reopened Chrome and WebKit using persistent, isolated profiles. Both listed the PSP folder without another authorization redirect. WebKit's first network interception missed the token request and the synthetic code received HTTP 400. I repeated the test with a fetch stub installed before startup and verified the authorization exchange and listing separately. No personal account or saves were used.

Chrome renewed after a five-hour clock advance and retried a rejected token. A simulated 503 kept the account connected, and an online event restarted synchronization. Revocation and explicit logout both left the next launch signed out. A direct Lights link rendered at 60 FPS with both workers while connected. The menu and Memory Stick browser checks passed on both engines.

A release-only build excluded the separate GPU work in progress. All 580 unit tests and 11 server checks passed. The five new session tests cover reopening, explicit logout, concurrent renewal, a single retry on HTTP 401, connectivity loss, revocation and an in-flight renewal completing after logout in another window.

All 19 PSP savedata integration cases passed in the working tree, including automatic saves, missing media, file listing and the extended secureversion case.

## Limits

The earlier login did not provide a refresh grant. Users need to sign in once after updating. A different browser profile or cleared site data also requires authorization. The tests used mobile browser emulation. They do not cover a physical iPhone Home Screen installation or a real Dropbox consent screen.

## Screenshots

Same Chrome test profile and viewport after a complete browser restart. The earlier player requested login. The new one retrieved the directory listing and exposed the account controls.

![Before, Dropbox settings after reopening Chrome](./images/2026-12-22-dropbox-installed-session/before.png)

![After, Dropbox settings after reopening Chrome](./images/2026-12-22-dropbox-installed-session/after.png)

## Prompts

> también ahora mismo si cierro la app instalada y la vuelvo a abrir el login de dropbox se pierde y tengo que volver a pulsar en hacer login en dropbox; debería conservarse

## Execution metadata

- Date — 2026-12-22
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
