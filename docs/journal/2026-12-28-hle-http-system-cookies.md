# Persist PSP HTTP system cookies between sessions

## Change

`sceHttpLoadSystemCookie` loads the emulated console profile's previously saved cookies. It checks HTTP initialization, the 130 KiB heap requirement reported by Jpcsp, and whether the guest already loaded the store for this session. `sceHttpSaveSystemCookie` requires that load and commits only unexpired persistent cookies. Session cookies still live in HTTP memory or in a game save state. The browser uses a separate IndexedDB database scoped to the console's storage key. Headless runs use the existing in-memory storage fallback. Cookie reads and writes omit their values from debug logs. The cookie library initializes when guest code first needs it. [PSP SDK HTTP API](https://pspdev.github.io/pspsdk/psphttp_8h.html) · [Jpcsp HTTP reference](https://github.com/jpcsp/jpcsp/blob/00ac4d6daedd89c0492093ae83fb0d3d819af414/src/jpcsp/HLE/modules/sceHttp.java)

The system cookie imports remain partial in the audit. Physical PSP results and interoperability with the firmware's `flash1` cookie file remain unverified. The emulator database uses its own format. [PSP flash1 file listing](https://wikiwiki.jp/psp-info/Flash1)

## Verification

- The relay regression first failed on missing `0xF1657B22`. It now invokes both system cookie imports through guest code and checks the initialization and heap errors, the save-before-load error, retry after a storage rejection, and the once-per-session load. Both engines end and reinitialize HTTP, then send a new request to the PSP peer. The server sees the persistent cookie and the session cookie is absent.
- The Chrome probe loads and saves through guest imports against a loopback TCP server, then reloads the document and switches from JIT to interpreter. The saved cookie reaches the server again. The session cookie and a separate console profile both produce an empty cookie header. The first probe allowed only 200 timer turns for the write. A longer wall-time window showed IndexedDB completing the transaction.
- Build, 1,112 unit tests, and 12 web server tests passed. `net/http/http`, `net/http/ids`, `net/inet/offline`, and `net/inet/tcp` passed on JIT, interpreter, and Wasm. The concurrent MediEvil commit `25282bba` adds a journal entry only.
- The six full JIT shards at `cea32f97` passed 809/810 initially on Deno 2.9.9 with macOS WebGPU. The results were 243/243, 114/114, 113/114, 113/113, 113/113, and 113/113. `net/inet/timing` measured 206 microseconds for `sceNetInetTerm` against 142 microseconds in the capture. The same bundle passed the case in isolation. The earlier full integration baseline also recorded a first-run mismatch in that fixture. [Earlier integration checkpoint](2026-12-27-hle-integration-checkpoint-tests.md)
- A separate clean temporary checkout of the dependency manifests accepted the npm lockfile with `npm ci --ignore-scripts` and the pnpm lockfile with `pnpm install --frozen-lockfile --lockfile-only --ignore-scripts`. Both pin `tough-cookie` 6.1.1 and `tldts` 7.6.10.
- The pinned audit contains 411 pending pairs, with 378 unregistered, 10 local placeholders, and 23 partial local implementations. The two system cookie imports moved from unregistered reference candidates to partial local behavior.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
