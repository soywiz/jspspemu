# Older save states and recovered HLE libraries

## Problem

Persistent restore replaces object properties with the saved properties. Old states therefore remove new fields even when those fields have constructor defaults in the running build. This affected partial aliases and registry category handles.

## Change

- Moved the current build's restricted-alias definitions and reexports outside the saved guest object graph. The existing native export rebinding continues to resolve saved calls by library and NID.
- Lazily initializes registry profile storage for states that predate writable registries. A restored read-only category retains its values and key indices through a converted handle. Impose settings initialize their defaults when an older state lacks the new parameter storage.

## Verification

- Two real encode/decode regression cases failed on older object layouts before the change. They pass afterward, including a restricted network alias, a kernel reexport, a legacy registry category, and default impose settings after restore.
- Build, `git diff --check`, and the 751-test Node unit bundle passed.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
