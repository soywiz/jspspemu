# Check out the PSP fixtures before running unit tests in CI

The GitHub Actions build job checked out only the main repository. Its unit suite stopped while loading the PSMF stream header from `data/pspautotests`. A clean export reproduced the same error. A trial synthetic header exercised the PSMF assertions without a submodule, but the same clean run then failed in the module loader tests, which need a compiled PRX from `data/pspautotests-disabled`.

The build job now checks out the pinned submodules recursively before installing dependencies. The integration jobs already check out the submodules. This keeps both the existing unit tests and the pinned fixture files in use.

## Verification

Re-ran the unchanged unit tests in the clean export with the fixture trees at the repository's two gitlink revisions. All 1,785 emulator unit tests and 14 browser-server tests passed. The separate Linux GPU edge and scheduler integration failures still require investigation.

## Execution metadata

- Date 2026-12-31
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
