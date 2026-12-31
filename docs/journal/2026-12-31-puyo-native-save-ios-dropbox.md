# Distinguish an unavailable Dropbox save from a damaged PSP save

## Problem

Puyo Pop Fever reported that the Memory Stick could not be used while saving on an iPhone. The next attempt on the phone succeeded. The original write error did not reproduce. The investigation did reproduce a separate failure when reading a save that existed only in Dropbox.

A synthetic Dropbox directory listed an existing Puyo save whose `PARAM.SFO` download returned HTTP 503. The mounted mirror turned the failure into a missing file and the PSP save loader returned `0x80110306` (`LOAD_DATA_BROKEN`). Puyo displayed a corruption warning and offered to create new system data.

## Change

Preserve download failures through the mounted Dropbox mirror and the emulator worker. An actual missing file still reaches the storage layer as a missing file. In `sceUtilitySavedata`, report file access failures separately from missing or malformed save metadata. The metadata parser and guest buffer behavior are unchanged.

An initial change to the save loader passed the unit regression but still reported corruption in WebKit. Tracing the normal browser entry point showed that the page's mounted mirror had already converted the failed download to `undefined`. Preserving the rejection corrected the error reported to the game.

## Verification

- The regression failed before the change with `0x80110306` instead of `0x80110305`. It covers automatic load, manual load and secure read. A failed transfer preserves the guest output buffer, missing or malformed metadata is still rejected, and the same valid save loads when the transfer succeeds.
- The production build, 1,805 unit tests, 15 local server tests and five Wasm PSP savedata fixtures passed. The local server tests needed loopback access on the retry.
- The European game (`ULES00294`) created and overwrote system data in macOS WebKit. With a simulated Dropbox account, file listings and uploads could fail while new game saves still committed to IndexedDB and loaded after a page reload. Dropbox account access and the game disc stayed local to the test setup.
- With the corrected build, Puyo received `0x80110305` (`LOAD_ACCESS_ERROR`) for the unavailable Dropbox download. The title displayed the same generic corruption prompt. In a separate browser run, a second device profile loaded the same game-generated save after the simulated service resumed and Safari reloaded. The recovery returned zero to the game and made no uploads or deletions.
- An iOS 26.5 Xcode simulator round-tripped local and staged Memory Stick data through Safari's IndexedDB. Safari exposed the WebGPU interface but returned no adapter, so the full game was tested in macOS WebKit. The physical iPhone's Inspector connection over Wi-Fi failed before a tab could be inspected. The original save failure remains unconfirmed.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Model `Unavailable (not exposed by runtime)`
