# PSP autotests

`data/pspautotests-disabled` pins the [upstream PSP autotests](https://github.com/hrydgard/pspautotests) used by PPSSPP. It includes the source, prebuilt executables and reference output captured on PSP hardware. The submodule keeps the full catalog available for compatibility work.

```sh
git submodule update --init --recursive
npm run integration_test
```

The default suite uses the upstream executables and their matching reference output. To try an upstream case, pass its path relative to `data/pspautotests-disabled/tests` and omit the extension. The runner compares its output with the matching `.expected` file and times out stalled tests.

```sh
npm run integration_test -- --psp-test=cpu/cpu_alu/cpu_branch
npm run integration_test -- --psp-test=cpu/cpu_alu/cpu_branch --interpreted
npm run integration_test -- --psp-test=cpu/cpu_alu/cpu_branch --wasm
```

Add the path to `test/pspautotests-enabled.ts` once it passes on all three backends. The previous fixture versions remain available in `data/pspautotests` for historical comparisons.
