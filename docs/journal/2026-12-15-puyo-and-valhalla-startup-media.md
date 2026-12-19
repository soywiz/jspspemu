# Puyo Pop Fever and Valhalla Knights startup media

## Problem

The European Puyo Pop Fever failed to reach normal play. The European Valhalla Knights went black after the first popup, before the title screen.

## Changes and investigation

Puyo had separate loader and audio problems. After loading its audio modules, an ATRAC path still needed to consume the live guest buffer and reject a frame with more channel units than the output could hold. The audio correction is in `17a3c85`. Reaching the first playable screen did not establish correct speed, which was investigated separately.

Valhalla needed the MPEG ring buffer callbacks to run on the calling PSP thread, where their file reads can complete before packet counts are consumed. The streamed MPEG implementation feeds the registered video and audio through the existing PSMF demuxer and decoders. See `60cc1d6`.

## Verification

The recorded Puyo audio and loader run passed 129 of 129 tests. The recorded Valhalla run passed 134 of 134 and includes PSMF start, stop, update, and buffer coverage. The Valhalla captures reach the title screen after the popup.

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
