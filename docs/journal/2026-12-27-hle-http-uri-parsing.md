# HTTP response and URI building exports

## Change

- Ported `sceParseHttpResponseHeader` (`AD7BFDEF`) and `sceParseHttpStatusLine` (`8077A433`) from the recovery. The parser stops at the supplied buffer or first empty header line and returns guest pointers into the response. It preserves the bytes of a matched value and its trailing whitespace.
- Added `sceUriBuild` (`7EE318AF`) to the current library. It reads the 44-byte guest descriptor produced by the parser, applies the component flags, and returns the required capacity including the terminator. It retains HTTPS as in the recovered implementation and Jpcsp. PPSSPP's builder rewrites HTTPS to HTTP, a difference that has no PSP fixture here.

## Verification

- Four guest syscall tests failed before the port on missing NIDs and passed afterward on the JavaScript JIT and interpreter. They cover header lengths, the CRLF boundary, status comment offsets, invalid status lines, URI flags, and size and output behavior.
- `net/parseuri/edge`, `net/parseuri/escape`, and `net/parseuri/parse` passed on both backends. Those fixtures exercise the existing URI reader and escaping behavior. The new synthetic guest test covers the builder and HTTP parsing.
- The Node unit bundle passed 708 of 708 tests. Build and `git diff --check` passed. The pinned references report 1,004 unregistered candidates after this batch.

## Remaining risks

The upstream parsers differ on malformed status lines, the HTTP header return value, and URI reconstruction. The port follows the recovered return value and the PPSSPP convention for response-header length. A hardware-produced fixture for these three exports is unavailable in the checked-in catalog.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: Unavailable (not exposed by runtime)
