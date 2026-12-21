# Leave deployment to Cloudflare Pages

## Problem

The Cloudflare Pages project already builds production from `main`. GitHub Actions also uploaded the player and attempted to publish a second site. Its deployment job requested Pages and identity token write permissions.

## Change

Removed the Pages artifact upload and deployment job in [CI](../../.github/workflows/test.yml). The [build instructions](../../README.md) now describe the Cloudflare output directory. Kept the tracked [isolation headers](../../dist/_headers) and the existing trigger, build, unit tests and six integration shards.

## Verification and limits

- Parsed both workflow versions as YAML and compared them after dropping only the two Pages steps from the original. The result matched, with read-only repository permissions.
- The Cloudflare production check for `c9c1b9f7` succeeded. The `pages.dev` site returned the camera-enabled player and both isolation headers.
- Checking the response server name alone was misleading. The public domain also returned GitHub origin headers and older HTML. Cloudflare listed the custom domain as verifying. Removing the workflow prevents further GitHub deployments while the domain transition is checked separately.

## Prompts

> quita github pages porque ya estamos deployando con cloudflare pages

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
