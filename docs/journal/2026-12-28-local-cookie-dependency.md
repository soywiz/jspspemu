# Restore the local web build after the cookie dependency update

The development server on port 8001 returned HTTP 503 because esbuild could not resolve `tough-cookie`. The package had been pinned in both lockfiles, but the existing pnpm install predated the dependency.

The checkout's pnpm store lacked the required tarball, so the offline install failed. Running `pnpm install --frozen-lockfile` installed the pinned package and its transitive dependencies. The running server rebuilt on the next request.

`npm run build` passed. The local server returned HTTP 200 for the menu and CPU worker. In an isolated Chrome tab, the menu opened and the Lights demo produced frames without any page exceptions. The dependency installation was local. Existing checkouts need to refresh dependencies after pulling a lockfile change.

## Execution metadata

- Date · 2026-12-28
- Provider · OpenAI
- Model · Unavailable (not exposed by runtime)
