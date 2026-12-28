# Expose Media Engine video decoder driver calls

## Changes

- Implemented `C441994C`, `E8CD3C75`, `8768915D`, and `4D78330C` in `sceMeVideo_driver`. The driver uses its type-first argument order and shares the existing codec lifecycle and decoded frame stores. The driver Open writes the work fields while the public codec Open supplies its context magic.
- PSPLibDoc identifies the four 6.60 NIDs in `me_wrapper.prx`. The pinned Jpcsp comparison groups them in `sceMeVideo`, its Java module name. The multipurpose `6D68B223` stays pending because the pinned ME handler omits the version and work-memory commands it delegates. [Firmware exports](https://pspdev.github.io/psplibdoc/modules/me_wrapper.prx_sceMeVideo_driver.html)

## Verification

- Both guest import tests initially failed at the missing Media Engine Open. They now decode real AVC access units through the driver to planar Media Engine RAM and compare all three planes byte for byte with the tiled output copied through the public codec. Stop and Delete exercise the same session through both entry points.
- The build, 922 unit tests, and 12 local server tests passed. `video/mpeg/avcdetail`, `video/mpeg/decodeend`, `me/vram/vram`, and `me/audiofifo/audiofifo` passed in the JIT and interpreter. Those captures exercise neighboring interfaces. The driver's hardware timing and undocumented types remain unverified.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
