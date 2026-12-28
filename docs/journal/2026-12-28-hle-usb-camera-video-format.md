# Apply USB camera resolution and frame rate commands

## Change

The private camera dispatcher now handles the one-value resolution command `0x09` and the frame-rate commands `0x0D` and `0x8000000D`. The camera rebuilds the streaming request when either setting changes. It preserves the configured JPEG budget and invalidates JPEGs from the previous request. Frame-rate changes also reset the origin of guest wait intervals. The two-value resolution command and physical sensor controls remain pending. [uOFW USB camera command and format tables](https://github.com/uofw/uofw/blob/master/src/kd/usbcam/usbcam.c)

## Verification

- The regression returned `0x8024390D` before the change on each engine. Both guest imports now set a live format, return the requested frame rate, reject invalid values, discard stale capture tokens, and copy a JPEG packet from the updated request into guest memory.
- The build passed. Unit and server results were 1031/1031 and 12/12. The PSP captures `jpeg/decode`, `jpeg/csc`, and `jpeg/mjpegcsc` passed in the JavaScript JIT and interpreter.
- Chrome with a canvas-backed `MediaStream` produced 160×120 and then 480×272 JPEGs under the same byte budget. The browser opened one stream and delivered no frames from the old request after reconfiguration. No physical accessory was used.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
