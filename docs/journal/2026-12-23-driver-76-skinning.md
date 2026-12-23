# Decode unsigned Allegrex vertex weights for Driver 76

## Problem

The opening street scene drew large triangles through the road and traffic. They persisted after disabling fast mesh batching and using precise blending. A vertex sample found two- and four-bone car meshes with byte weights such as `102, 153`, `128, 128` and `255, 0`. The shader interpreted the first pair as 102 and −103, divided by their sum and displaced vertices far outside the car.

## Change and investigation

PPSSPP `ee224a78` uses unsigned fixed-point values divided by 128 or 32768 in `GPU/Common/VertexDecoderCommon.cpp` and accumulates the weighted bone transformations directly. Jpcsp `00ac4d6d` reads and scales the same types in `VertexInfoReaderTemplate.java`. Match this rule for shader positions and normals, CPU-projected sprites and carried normals. Align the CPU calculation with the bounding-box path, which already read unsigned weights. The position keeps a homogeneous component of one and normals keep zero. Floats retain their encoded values.

## Verification

- A WebGPU test comparing equivalent weighted and pretransformed triangles failed with 496 differing samples before the change. It now matches all 12,288 sampled pixels for each of the byte, short and float inputs.
- A projected-sprite test failed with stretched coordinates before the change. It now matches the equivalent vertices with the transform already applied. Build, 658 unit tests, 12 player/server tests, 53 WebGPU edge cases and 25 PSP graphics cases passed.
- Restored the same opening camera from slot 2 and captured the canvas at guest vblank 9,125 before and after the fix. Continued through the HUD tutorial, accelerated, steered and hit a police car. The geometry stayed coherent along that route. The 7.2-second input sample averaged 47.2 FPS at 4×. The game still spends about 11.5 ms per frame in the GE list query that reports completion. Other routes and game modes remain unverified.

## Screenshots

Both captures are from the same emulated vblank at 4× with fast rendering enabled.

![Triangles cross the street and obscure the car before the correction](./images/2026-12-23-driver-76-skinning/before.png)

![The road, car and driver are visible after correcting the blend weights](./images/2026-12-23-driver-76-skinning/after.png)

## Execution metadata

- Date — 2026-12-23
- Provider — OpenAI
- Model — gpt-6.2-sol
