# Controller interception and impose settings

## Change

- Ported controller button interception to the current sampling implementation. The mask applies when returning positive and negative samples and the latch. Button mappings, sample timing and the scheduler stay in the current controller.
- Added six firmware NIDs for impose setting reads, writes and change flags. Language and the backlight timeout use the current setting fields. Other settings stay in the guest module and can be queried through either import library. Older state without parameter storage initializes defaults on first use.

## Verification

- Four guest syscall tests failed before the change on missing NIDs and passed afterward on both the JavaScript JIT and interpreter. They verify keyboard-bit masking at the controller sample boundary, latch behavior, setting validation, and change flags shared with the driver library.
- All six PSP controller fixtures passed on both backends. Build and the 750-test Node unit bundle passed.
- Opened the built player at `/#samples/sprite.pbp` in local Chrome. An adapter was available, the visible canvas was `webgpu_canvas`, and the demo continued at 60 FPS after an ArrowRight press. No browser console errors were observed.
- The pinned audit reports 830 unregistered candidates. The new user NIDs are `7CA723DC` in `sceCtrl` and `0F067E16`, `3C318569`, `531C9778`, `810FB7FB`, `B415FC59`, and `DC3BECFF` in `sceImpose`. The existing driver aliases also resolve the matching reference NIDs.

## Remaining risks

The host keyboard smoke test did not verify guest interception visually. The guest regression does verify the returned samples. The controller applies interception to the existing shared user and driver sampling path. PSP behavior for kernel-only readers and the hardware effects of obscure impose options remain unverified.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
