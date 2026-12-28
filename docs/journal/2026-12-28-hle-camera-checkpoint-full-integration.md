# Full integration at the USB camera controls checkpoint

## Verification

- Ran all six integration shards from an isolated archive of published commit `6d2a3631`, using Deno 2.9.9, the local WebGPU adapter, the locked Node dependencies, and both PSP fixture submodules. The first run passed 807 of 808 cases. Results by shard were 241/241, 113/114, 114/114, 113/113, 113/113, and 113/113.
- The sole failure was `threads/scheduling/callcosts`. The second mono ATRAC decode took about 700 microseconds, as expected. The lower-priority thread received 50–90% of the interval instead of more than 90%. An isolated retry passed. The same output difference had already been reproduced with published commit `4f66d20f`, before the camera controls.
- A separate Chrome check passed using a synthetic `MediaStream` from a canvas. It exercised the permission request, retry, and the pixels of the rotated and zoomed JPEG. The run did not access a physical camera.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
