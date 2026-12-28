# Reproducible HLE candidate reviews

## Change

- Added a checked-in review table keyed by library and NID. It records source evidence for reference placeholders, library differences, partial operations, and confirmed local placeholders. A successful runtime lookup establishes registration only until behavior is reviewed.
- The `--review` option adds the evidence to JSON and can emit a tab-separated list. Review entries join to exact library and NID pairs, so a similarly named import in another library keeps its own status. Existing summary and JSON output apply when the option is omitted. [Review table](../hle-reference-reviews.tsv)

Run the following command using local checkouts of PPSSPP `29f0a23` and Jpcsp `00ac4d6`.

```sh
npm run -s hle:compare -- /path/to/ppsspp /path/to/jpcsp --missing --review
```

Use `--review --all --json` to include entries marked unimplemented by the references and to find registered local placeholders.

## Verification

- Before the change the command rejected `--review`. The unit regression now checks exact matching across libraries, local placeholders, reference markers, and unreviewed candidates.
- On the pinned checkouts, adding the review field preserves all 5,001 runtime audit rows. The table covers 185 of the 520 unregistered candidates and separately identifies seven registered local placeholders. The other 335 unregistered candidates still need review.
- Build, 894 unit tests, and 12 local server tests passed. The reviewed TSV for `sceHttp` contains all 28 unregistered candidates with their reference evidence.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
