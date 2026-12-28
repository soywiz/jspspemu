# Stage large WebGPU uploads in a mapped buffer

## Investigation

The [GE upload trace](2026-12-28-spider-man-ge-index-uploads.md) recorded 394.3 MB of geometry writes and 204.3 MB of uniform writes in the measured Spider-Man 3 encounter including the lead-in. Reducing the index width saved bytes but increased replay time. This experiment preserved the draw buffers and shaders and changed how the worker submits their bytes to WebGPU.

## Change

When geometry and uniform data total at least 256 KiB, the renderer writes both to one mapped buffer. It unmaps that temporary allocation and queues its copies before texture filtering and drawing. The destination buffers keep their existing offsets and bindings. Later uniform wraps reuse geometry already submitted and copy only the appended range.

Small submissions use the queue's write path. The same path handles sizes exceeding the device's single-buffer limit and synchronous failures to map the staging buffer. The renderer destroys the staging buffer after submission. WebGPU permits initial mapping for a copy-source buffer and retains its allocation for already submitted work. [WebGPU buffer creation](https://www.w3.org/TR/webgpu/#buffer-creation) · [WebGPU buffer destruction](https://www.w3.org/TR/webgpu/#dom-gpubuffer-destroy)

## Verification

- The new unit regression originally found no bytes in the staging buffer. It now checks the copied geometry suffix and uniforms, the order of the upload, filter and draw buffers, release after submission, reuse of uploaded geometry, and the fallback when mapping fails.
- A six-launch prototype comparison in Chromium at 4× and xBRZ used the same slot and input over vblanks 8818–8944. The first-load median fell from 2,972 to 2,869 ms using mapped uploads for batches of 256 KiB or more. The second-load median fell from 2,709 to 2,603 ms. Mapping every upload had comparable medians of 2,883 and 2,581 ms. The threshold retains queue uploads for small submissions. One control window with fewer presentations was excluded. All 11 included captures were byte-identical.
- In the eight-launch comparison of the final builds, first-load medians fell from 2,892 to 2,838 ms and second-load medians fell from 2,646 to 2,583 ms. Second-load time blocked on GE enqueue replies fell from 571 to 492 ms. All 16 windows matched 378 enqueues, 156 presentations and the final captured pixels. The encounter still runs below the original rate.
- The web build passed. Verification passed 1,032 unit checks, 12 serving checks, the 128-case integration shard including the standalone WebGPU suite, and nine selected PSP rendering cases.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
