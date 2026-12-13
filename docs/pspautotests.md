# PSP autotests

`data/pspautotests-disabled` pins the [upstream PSP autotests](https://github.com/hrydgard/pspautotests) used by PPSSPP. It includes the source, prebuilt executables and reference output captured on PSP hardware. The submodule keeps the full catalog available for compatibility work.

```sh
git submodule update --init --recursive
npm run integration_test
```

The legacy integration fixtures are in `data/pspautotests`. To enable an upstream case, compare its output with the matching `.expected` file and verify it on the interpreter, JavaScript dynarec and Wasm dynarec before adding it to the integration suite.
