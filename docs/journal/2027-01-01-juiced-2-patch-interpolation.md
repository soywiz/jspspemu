# Reuse float32 exponents during GE patch interpolation

## Profile

A Chrome V8 profile of the late first HIN race spent 406 ms in patch tessellation and 599 ms in clipping across a 4,669 ms window after the first 60 guest VBlanks. The CPU worker was idle for 3,077 ms and the Wasm compiler worker for 4,628 ms. The GE worker was idle for 273 ms. These are inclusive samples from parallel workers.

A bounded cache for decoded clip positions, larger transient clip bounds and 16-bit geometry uploads were tested in separate diagnostic builds. The cache and bounds overlapped the controls. The 16-bit upload path fell to 47.51–48.41 FPS against 49.76–49.95 FPS in its adjacent controls. Scratch control buffers for patches overlapped the version that only skipped redundant interpolation, so the change keeps the existing control and mesh allocation paths.

## Change

Use the stored float32 bit patterns for patch control exponents and reuse the exponent of the shared intermediate sample. Preserve the GE's truncation at each interpolation stage. Read Bézier endpoints directly, including the two samples used by the normal calculation. Skip the unused interpolation of UV controls when the patch uses generated coordinates.

## Verification

- The updated regression fails when bundled with the earlier patch implementation and passes with this change. It checks the rounded center, generated UVs and the upper bound on float reinterpretations. An independent comparison produced identical vertex bytes, element bytes and bounds across 850 projected and through patches. It covered indexed and sequential input, Bézier and spline modes, generated UVs, colors, normals, weighted input and exceptional float32 values.
- The production build passed. All 1,827 unit tests, 15 isolated server checks and six PSP patch, primitive and clipping fixtures on both Wasm and the interpreter passed. The sandboxed server check could not bind loopback. The standalone rerun with loopback passed all cases.
- Three alternating Chrome replays at 3× with xBRZ started from the local checkpoint at guest VBlank 12,915. The checkpoint carries no compilation hints. The controls reached 48.11, 47.47 and 47.41 FPS after the first 60 VBlanks. The new build reached 48.28, 49.41 and 52.23 FPS. Each replay presented 239 images, and the longest intervals on the new build were 199.74–204.05 ms. Compiled JavaScript dynarec functions and Wasm compilation failures both remained at zero. Ending captures of the new build matched captures from repeated runs of the control worker byte for byte. The race can also end a replay at a different animation moment. The dense segment remains below a sustained 55 FPS.
- A longer pair of replays presented 599 images from the same checkpoint. The control reached 57.15 FPS after the first 60 VBlanks and the new build reached 57.70 FPS. The next two 60-VBlank windows still ran at 50.58 and 51.33 FPS on the new build. The longest interval was 183.80 ms. Both runs reported zero JavaScript dynarec compilations and zero Wasm failures.

## Execution metadata

- Date `2027-01-01`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
