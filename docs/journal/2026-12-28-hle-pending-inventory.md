# Include registered HLE gaps in the pending inventory

## Changes

- `hle:compare --pending` includes unregistered reference candidates and registered pairs reviewed as local placeholders or partial local behavior. The result carries source evidence from the review table. `--missing` remains the raw registration query.

```sh
npm run -s hle:compare -- /path/to/ppsspp /path/to/jpcsp --pending --json
```

## Verification

- The command first rejected `--pending`. On PPSSPP `29f0a23` and Jpcsp `00ac4d6`, it now reports 419 rows, including 414 unregistered candidates and five registered placeholders. Running `--missing --review` separately returns the same 414 unregistered pairs.
- The regression covers missing candidates, reviewed local placeholders, reviewed partial behavior, ordinary registrations, and reference-only placeholders. The build, 1023 unit tests, and 12 local server tests passed. Behavior inferred solely from registration still needs source or guest test evidence.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
