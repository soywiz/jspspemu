# Restore Cloudflare Pages builds with the frozen pnpm lockfile

The public domain and the project's Pages domain were serving revision `9f1a21c7` from December 28. Cloudflare reported build failures starting with `e2c974b6`. The deployment log and a clean frozen pnpm install both reported that `@ai-ecoverse/wasm-tls-engine@4.3.0-5` was declared in `package.json` and missing from the pnpm lockfile. The npm lockfile already recorded the same version and integrity.

Regenerated the pnpm lockfile without changing the package version or the npm lockfile. The GitHub CI build already reached its unit tests before failing on a missing submodule fixture. That error is independent of the Pages dependency install. The push credential rejected changes to the Actions workflow, so the deployment fix ships without a workflow change.

The preceding deployed revision passed frozen lockfile validation. The newer revision failed until the dependency was added to the lockfile. A clean checkout then installed with pnpm 10.11.1 on Node 22 and built with `CF_PAGES_COMMIT_SHA` set. The launcher referenced the versioned app bundle and the build contained all three TLS runtime assets.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
