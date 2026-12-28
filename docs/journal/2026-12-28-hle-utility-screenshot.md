# PSP utility screenshots on Memory Stick

## Change

- Implemented the automatic screenshot dialog and its update and shutdown imports (0xAB083EA9 and 0xF9E0008C). The utility reads the guest framebuffer rectangle, converts PSP display pixels, and writes PNG or JPEG under `ms0:/PSP/SCREENSHOT/<title-id>/`. The Memory Stick file system handles autonumber collisions without overwriting an earlier image.
- The dialog reports capture and storage errors in its guest result field. Framebuffer reads use the display memory path, including VRAM readback when the GPU owns the current pixels.

## Verification

- Both guest engines originally received the unavailable-dialog error. Each now saves two numbered PNG images with exact red, green, blue and white pixels cropped from a 5650 framebuffer, and a JPEG decoded independently by the test. The tests exercise the dialog lifecycle, missing Memory Stick and an invalid framebuffer.
- Build, 850 Node tests, and 12 local server tests passed. Four PSP utility-dialog fixtures passed on the JIT and two passed on the interpreter. The hardware fixtures cover dialog status and parameter size checks. The captured image contents were checked with synthetic guest input.
- After integrating the concurrent GPU transfer change, the build, 851 Node tests, 12 server tests, two utility-dialog fixtures, and `video/mpeg/avcdetail` passed again. The initial transfer filter named a fixture that is absent from the catalog. The actual `gpu/transfer/overlap` and `gpu/transfer/mirrors` fixtures passed.
- The Jpcsp capture path and the uOFW screenshot error definitions guided the implementation. Continuous capture (0x86A03A27) remains unresolved because the references change dialog state without taking a sequence of images. Interactive capture, slideshow and PSP photo metadata remain unverified. The pinned audit reports 646 unresolved candidates.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
