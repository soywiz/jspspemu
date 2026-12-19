# Make the GE stall ordering test independent of host pauses

## Problem

The shared stall test intermittently rejected the last update while testing the WipEout changes. The worker offers the next mailbox sequence only within a one-millisecond burst. A host pause could exhaust that budget between two synchronous calls, closing the offer before the test had a chance to send the deliberately stale update after END.

## Change and verification

Freeze `performance.now` with `Object_definePropertyTemporarilly` for the synchronous stall command in `test/gpuTest.ts`. The real worker timeout, atomics and assertions are unchanged. This test checks the ordering of a single burst. It does not exercise timeout fallback.

In temporary bundles, a five-millisecond pause just after publishing the third request reproduced the original failure (310 of 311 passed) and passed with the controlled clock (311 of 311). No pause is included in the repository. The normal `npm run unit_test` also passed all 311 cases and the isolated server check.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
