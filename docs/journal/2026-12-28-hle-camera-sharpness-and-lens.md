# USB camera sharpness and lens driver state

## Change

- Implemented the sharpness getter and setter and read the control from both video setup records. The browser sharpens captured pixels before JPEG encoding. A zero setting keeps the original edge contrast.
- The virtual camera reports the older transport version. It retains the automatic reversal setting and validates lens callback UIDs, duplicate registrations, and unregistration. Like PPSSPP, the virtual camera has a fixed lens and produces no lens-rotation events.

## Verification

- Both guest engines originally failed at the missing sharpness and camera version exports. The new tests exercise setup and live requests, invalid settings, guest callback registration and removal, and readback of the automatic reversal switch.
- In Chrome, the synthetic image had a decoded edge contrast of 24 with both sharpness settings before the browser change. The updated case verifies a higher edge contrast at maximum sharpness and still passes the existing capture and color checks.
- Build, 885 unit tests, and 12 local server tests passed. Four PSP JPEG and callback fixtures passed on the JIT and two passed on the interpreter. The pinned inventory fell from 536 to 531 unresolved candidates. The physical sharpness response and lens movement were not verified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
