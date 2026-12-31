# Keep focused PSP keyboard letters visible

## Problem

During a new Driver 76 profile, clicking J inserted the letter. For part of the focus transition the on-screen key became hard to read. Its foreground changed to dark blue immediately while the background was still fading from dark blue to light blue.

## Change

Update the PSP keyboard key background when focus changes. Keep the scale and shadow transitions. The system dialog choices continue to use their existing background transition.

Both captures show the same Spanish profile dialog in headless WebKit, 20 ms into the focus animation on J.

![Before, the dark J briefly overlaps the dark background](images/2026-12-31-driver-76-keyboard-focus/before.png)

![After, the dark J is already on the bright focus background](images/2026-12-31-driver-76-keyboard-focus/after.png)

## Verification

The keyboard regression failed on the published stylesheet in both headless WebKit and Chromium with normal motion. It passed in both engines with the fix, and with reduced motion. The existing assertions verify that J fits in the final column, is selectable, and inserts into the profile field. The page-switch test confirms that switching letter and number layouts retains focus and text. Both engines launched the bundled Cube demo through its player link and presented frames. The production build and 1,767 unit tests passed. All 14 local server tests passed after rerunning with permission to bind a loopback port.

The first browser harness left the keyboard behind the launcher overlay. Running the checks over the active Cube screen put the dialog in its normal player layout. Its frame readiness assertion also needed to parse the number at the start of the FPS label.

## Execution metadata

- Date `2026-12-31`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
