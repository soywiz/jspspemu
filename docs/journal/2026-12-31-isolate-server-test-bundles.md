# Keep the loopback server test out of the local build output

## Problem

The WipEout Pulse browser probe displayed a revision beginning `ab79` even though the worktree was on `6a4e8cf4`. The loopback server test sets a simulated Cloudflare revision to exercise build metadata. Its esbuild server also wrote generated bundles into the workspace `dist` directory. Reading `app.js` before and after the test confirmed that the fake revision replaced the build produced by `npm run build`.

## Change

Run the integration server in a temporary project directory with its own `dist`. Link the application source and installed dependencies and copy the launcher markup and build inputs. The test still starts the normal server with a synthetic revision and checks live responses from the launcher and workers. It now also checks that the original workspace bundle is unchanged. The test removes its temporary project after the server stops.

## Verification

The new bundle comparison failed with the original fixture after a clean build. It passed with the temporary fixture. The build, 1,790 unit tests and all 14 server checks passed. The served test bundle contained the simulated revision and the workspace bundle retained the real revision and date. The Wasm compiler worker still served its artifact version and all checked responses supplied the existing cross-origin isolation headers.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
