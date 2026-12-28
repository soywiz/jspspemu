# USB camera image controls before JPEG encoding

## Change

- Implemented the brightness, contrast, saturation, exposure, and image-effect getter and setter pairs. Both video setup records supply the initial values. Live changes replace the frame request so delayed frames from the previous settings are discarded. Still input uses the current image settings when the request starts.
- The browser applies the PSP controls to captured pixels before encoding the guest's JPEG. The output uses the documented exposure steps and effect modes. The color and exposure mapping approximates the PSP camera's sensor processing in software.

## Verification

- The missing brightness export failed in both guest engines. Both now pass register-facing checks for standard and extended setup, each getter and setter, bounds, and frame request renewal.
- Headless Chrome exercised synthetic camera capture and decoded the resulting JPEGs. Pixel checks covered brightness, contrast, saturation, exposure, negative, and the blue tint. The full browser case also checked the earlier permission, cancellation, orientation, and zoom behavior. The browser test used a canvas as the source.
- Build, 882 unit tests, and 12 local server tests passed. Four PSP JPEG fixtures passed on the JIT and two passed on the interpreter. The pinned fixture catalog has no camera capture PRX. The pinned HLE inventory fell from 546 to 536 unresolved candidates.
- After incorporating the concurrent GE matrix cursor change, the build, 883 unit tests, and 12 server tests passed. The JIT passed the two JPEG fixtures and two lighting fixtures. The interpreter passed the two JPEG fixtures.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
