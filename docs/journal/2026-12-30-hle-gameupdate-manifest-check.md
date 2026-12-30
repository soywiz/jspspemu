# Run cancellable Game Update manifest checks

## Problem and change

The European Patapon 3 executable (`UCES01421`) calls Init, Run and Term from its update worker and keeps Run's return code. Its separate stop path calls Abort. The original loader resolved these imports to placeholders. Both pinned references leave the update operation inert. [Original worker investigation](2026-12-30-hle-gameupdate-patapon3-abi.md) · [PPSSPP 29f0a23](https://github.com/hrydgard/ppsspp/blob/29f0a23/Core/HLE/sceGameUpdate.cpp) · [Jpcsp 00ac4d6](https://github.com/jpcsp/jpcsp/blob/00ac4d6/src/jpcsp/HLE/modules/sceGameUpdate.java)

The four calls now own an update session and a bounded HTTPS check for the booted game's title ID. The check uses the virtual infrastructure network and the existing HTTPS engine with its default trust store. The response is checked against the title ID and the installed APP_VER. A manifest with no newer version completes with an empty result record. Failure preserves the caller's record. Abort stops the outstanding check with the documented guest error, and Term releases an idle session. [PSP title manifest URL](https://github.com/hosamn/ps4cusa/blob/main/readme.html#L1784) · [Game Update errors](https://psp-homebrew-community.github.io/wiki/troubleshooting/error-codes.html)

## Verification

- The new guest tests failed on unresolved imports with the baseline exports. On all three backends, the updated tests cover invalid records, unavailable networking, invalid manifest or title, current and newer versions, concurrent calls, cancellation, and retry. Controlled manifest responses exercise the parser and the guest result record.
- The full suite initially caught a change in PRX linkage priority. The implemented imports now prefer a loaded guest export and fall back to HLE when that export is unloaded. The linkage test exercises loading, unloading and both directions of save-state restore on all three engines.
- A Node TLS peer sent its fixture certificate through the actual virtual TCP path. The updater made a TLS handshake and returned the Game Update connection error because the certificate was outside the default trust store, even after the guest had trusted that CA for its own HTTPS requests. The transfer sent no application request and preserved the result record.
- The original Patapon 3 worker at `0x08a2d60c` ran Init, Run and Term and stored `0x80560006` with its 16-byte result on JavaScript dynarec, interpreter and Wasm. Its loaded PARAM.SFO identifies APP_VER `01.00`. The same worker received success when a controlled manifest reported that exact version.
- The final build passed with 1,586 unit tests and 14 local server tests. PSP captures for HTTP, HTTP IDs, APCTL initialization and NP Auth ticket parameters passed on all three engines. An unrelated timing failure in the Wasm scheduler test during the first unit run did not recur on the final run.
- Both public PlayStation hosts tested through normal host HTTPS failed certificate verification. The title manifest and update installation were therefore unverified against the live service. The virtual LAN still confines traffic to its existing peers. A newer advertised package returns an unsupported-operation error. The positive firmware result layout, package installation, and physical timing remain open.
- The pinned audit contains 548 pending pairs with all of them registered. Term's local lifecycle is verified. Init, Run and Abort remain partial.

## Execution metadata

- Date `2026-12-30`
- Provider `OpenAI`
- Model `Unavailable (not exposed by runtime)`
