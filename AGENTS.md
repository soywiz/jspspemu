# jspspemu

jspspemu is a PSP emulator written in TypeScript. It runs in modern browsers and has a headless Node.js entry point.

## Repository map

- `src/app.ts`, `src/ui/player.css`, and `dist/index.html` define the browser interface. `src/emu/emulator_controller.ts` connects it to WebGPU, audio, input, and the optional GPU developer panel.
- `src/emu/emulator.ts` owns the shared emulator lifecycle. `src/headless.ts` is the Node.js entry point.
- `src/core/` implements the CPU, GPU, memory, and other emulated hardware. `src/hle/` implements PSP system modules and virtual filesystems. `src/format/` parses file formats.
- `test/` contains the test suites. `data/pspautotests` contains the legacy integration fixtures. `data/pspautotests-disabled` contains the upstream PSP autotest catalog used by PPSSPP. `data/samples` contains browser demo assets.

## PSP emulator references

- Compare PSP hardware behavior against mature implementations in [PPSSPP](https://github.com/hrydgard/ppsspp) and [Jpcsp](https://github.com/jpcsp/jpcsp).
- Follow the [PSP emulator reference skill](.agents/skills/psp-emulator-references/SKILL.md) to find relevant code and reproduce differences with PSP samples or autotests.

## Development and verification

- Use Node.js 18.19+ within the Node 18 series, or Node.js 20.10 and later. Install the locked dependencies with `npm ci`.
- Initialize the test fixtures with `git submodule update --init --recursive` before running integration tests.
- Run `npm run build` or `pnpm build` to type-check, bundle the app, and prepare its static assets. With pnpm, use `pnpm install --frozen-lockfile` first. Publish the entire `dist/` directory, including its `samples/` and `data/` subdirectories. Run `npm run serve` for local browser testing and use the URL it prints.
- Add automated tests for bug fixes and behavior changes. A regression test should fail before the fix and pass afterward. Reuse the existing test suites and fixtures when possible.
- Run `npm test` for both test suites. Use `npm run unit_test` or `npm run integration_test` to run a suite separately.
- Integration tests require Deno 2.9.9 or later and a WebGPU adapter. Linux CI uses Mesa Vulkan (lavapipe). Run `npm run integration_test -- --shard=1/6` for one shard or `npm run integration_test -- --psp-test=gpu/primitives/lines` for one case. Deno renders directly to an OffscreenCanvas and runs paired consoles in workers.
- For CPU changes, run `npm run test_interpreted`. For changes to the experimental Wasm backend, run `npm test -- --wasm`.
- For player changes, check the affected flows in a browser with WebGPU. Use a bundled demo to verify rendering and exercise any affected loading, input, or developer-panel controls.

## Working in the codebase

- Match the surrounding TypeScript style and reuse existing emulator abstractions. Keep browser-specific DOM code out of the shared emulator so headless execution still works.
- When changing PSP behavior, preserve syscall NIDs and argument types, register and memory semantics, and existing file-format compatibility unless the change addresses them directly.
- Keep the GPU developer panel closed by default. When changing the player, preserve local file loading, existing `#` links to games, and keyboard, gamepad, and touch controls.
- Edit `dist/index.html` directly for markup. The app bundle, stylesheet, source maps, and copied demo assets are generated. Update the source files or `utils/prepare_web.js` for those changes.

## Engineering journal

- Add a dated Markdown entry under `docs/journal/` after each completed engineering step. Follow the [journal format](docs/journal/README.md).
- Record the problem, the implemented change or verified finding, the checks performed, and any remaining regression risks. Include meaningful paths that failed, why they were tried, and the evidence that ruled them out.
- Include before and after screenshots only when they demonstrate a visible change or fix. Capture the same scene and settings on both builds and follow the journal's image conventions. For nonvisual work, record measurements and test results without screenshots.
- Write journal entries in English. Keep them focused on engineering work and omit conversation transcripts.
- Include an `Execution metadata` section with the date, provider, and exact active model when the runtime exposes them. Obtain this information from the execution context. For an unavailable exact identifier, record `Unavailable (not exposed by runtime)`.
- Keep new entries in `docs/journal/`. Once a note has been turned into follow-up work or linked to an existing task, move it to `docs/journal/processed/` and retain it as history.
