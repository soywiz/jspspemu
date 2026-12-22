# Engineering Journal

Create a short Markdown entry named `YYYY-MM-DD-topic.md` for each completed engineering step. Use a descriptive title and headings such as `Problem`, `Change`, `Investigation notes`, and `Verification`. Record meaningful failed approaches and the evidence that ruled them out.

Include an `Execution metadata` section with the date, provider, and exact model reported by the runtime. Record `Unavailable (not exposed by runtime)` for metadata the runtime does not expose. Write entries in English and omit conversation transcripts.

## Visual changes and fixes

Include a pair of screenshots only when they show the visible difference caused by the change. For performance, audio or other work with unchanged visuals, document measurements and test results without images. Differences in animation timing alone do not warrant a comparison.

Capture the same scene, camera and render settings before and after the change. For an animated scene, record the input or save point used and describe any timing differences. Capture only the relevant game or emulator view.

Store the images in `docs/journal/images/YYYY-MM-DD-topic/` as `before.png` and `after.png`. Embed both in the entry with relative Markdown paths, descriptive alt text and a short explanation of what changed. If the fix is already in your working tree, capture the earlier revision separately. Keep the images in place and adjust their relative links when moving the entry to `processed/`.

Leave new entries here until their findings have been reviewed and recorded as follow-up work. Then move them to [processed](processed/README.md).
