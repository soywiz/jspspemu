# Restore PSP library exports by NID across handler changes

## Problem

After adding the on-screen keyboard, two earlier Metal Slug Anthology saves failed to restore with an incompatible state error. Tracing the failing reference led to the sceUtility NID 0xF3F76017. Several exports previously shared a status stub name. Giving one its own implementation changed the first path by which the serializer reached it.

## Change

Resolve the saved NID table of each live ModuleWrapper before rebuilding the object graph. Bind its functions and both call targets to the current launch, keeping the current lookup tables and their new exports intact. Reject missing or inconsistent NIDs. Looking up the old name alone could bind the syscall to a different export.

## Verification

A unit test reproduced the failure with a split handler and now checks both the saved import and the live library. A second test rejects a missing NID even if the name matches. The production build, all 343 unit tests, server check and five PSP utility dialog cases passed.

Loaded the original European disc's menu in slot 2 and Mission 1 in slot 4 from persistent storage in the production player. Movement, firing and jumping worked and the game settled at 30 FPS. Neither slot was rewritten.

## Limits

This covers changes to native lookup paths. A missing library, an incompatible object layout or guest code that had already stalled before saving may still require an earlier checkpoint.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
