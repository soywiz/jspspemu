# Limit CPU staging for framebuffer uploads

## Problem

Safari reported reloading the page for excessive memory use during the Chains of Olympus investigation. The test environment also had multiple browser and server processes, which were shut down after the measurement. The reload provided no allocation breakdown.

Every framebuffer eagerly reserved full-resolution CPU color and stencil arrays. At 4× with a 512-row target that was 20 MiB per framebuffer, even when draws and copies stayed on the GPU. Uploading a narrow color stripe also passed the full staging array to WebGPU. WebKit's queue proxy copies incoming texture data across the GPU process boundary. [WebKit RemoteQueueProxy](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/WebProcess/GPU/graphics/WebGPU/RemoteQueueProxy.cpp#L89-L103)

## Change

CPU uploads now allocate reusable color staging on first use and grow it to fit the uploaded region. The color copy uses tightly packed rows and transfers just the current region. Stencil staging is allocated at the first stencil upload and keeps its existing full-plane semantics.

## Verification

The regression fixture created a framebuffer with a 512-row capacity at 4×, uploaded a 64-pixel-wide, two-row preview and checked every resulting pixel. The upload used 8 KiB of staging and left stencil staging unallocated. The test failed with the previous framebuffer implementation. All 37 WebGPU framebuffer restore tests, 1,451 unit tests and 14 local server tests passed. The production build passed. These checks establish the staging reduction. Safari's overall allocation peak and the source of the page reload still need a sustained measurement.

## Execution metadata

- Date 2026-12-29
- Provider OpenAI
- Exact model Unavailable (not exposed by runtime)
