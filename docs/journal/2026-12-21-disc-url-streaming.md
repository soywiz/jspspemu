# Keep small remote disc images seekable

## Problem and change

A small ISO went through the full-file executable download path. Short responses at the end of a buffered stream could cause a recursive retry. Send range requests for ISO, CSO and CHD links regardless of size, trim the last read at EOF and retain the body once if a server answers a range with HTTP 200.

## Checks and limits

The new cube.iso test failed because the old URL stream was already fully materialized. It passes with 519 unit tests and three server tests. In an isolated Chrome session, opening a URL for the 468,992-byte sample sent HEAD and one GET for bytes 0–131071. It reached the Cube sample at 60 FPS. Reloading its hash link against a mock that ignored the range also worked with one GET. A server without byte ranges may still send the entire image.

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
