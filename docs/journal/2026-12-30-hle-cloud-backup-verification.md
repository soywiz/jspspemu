# Verify the final cloud recovery patch against its Git tree

## Finding

The original bundle contains the replay commit `a9b3ea37` and the corrected checkpoint `c0f05289`. Applying the archived `jspspemu-hle-cloud-recovery.patch` to `514634c4` reproduced the replay tree. Its only difference from the corrected checkpoint was the masked URI separator expression captured during recovery.

## Change and verification

Generated `jspspemu-hle-cloud-verified.patch` as a binary-capable Git diff from `514634c4` to `c0f05289` and saved it beside the original patch and bundle. Applied it to an isolated Git index initialized from `514634c4`. The resulting tree was `67968e9709a44c92f0ab16ebe890ce3dfcb56195`, identical to `c0f05289`. A reverse applicability check passed. The line at the end of the historical libc file produces a whitespace warning and is part of the verified tree.

## Execution metadata

- Date 2026-12-30
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
