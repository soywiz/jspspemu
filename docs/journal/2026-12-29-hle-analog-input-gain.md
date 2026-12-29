# Apply PSP analog input gain and automatic level settings

## Problem

`sceAudioInputInit` and `sceAudioInputInitEx` enabled capture while leaving the gain and codec parameters unapplied. The firmware programs the WM8750 right input, which supplies the mono capture samples. The basic initializer supplies three arguments and default automatic level timing values. The extended initializer passes all six signed words to the codec setup. [uOFW audio driver](https://github.com/uofw/uofw/blob/master/src/kd/audio/audio.c) · [uOFW WM8750 driver](https://github.com/uofw/uofw/blob/master/src/kd/codec/codec.c)

## Change

Apply the WM8750 fixed gain mapping with its 0.75 dB quantization and saturation. A negative target selects the automatic level model, which uses the firmware's target, gain ceiling, hold, decay, attack and noise gate settings. The envelope persists across captures using the same settings. Each accepted capture retains the settings selected when it started. The gain and envelope are save-state data. USB microphone and camera capture still use unadjusted host PCM. [WM8750 datasheet](https://hitmen.c02.at/files/docs/psp/WM8750.pdf#page=21)

The software controller estimates peaks at the guest capture sample rate. The hardware peak detector, ADC filter, behavior during live reconfiguration and component tolerances remain unmeasured. The six user and driver entry points remain partial in the audit.

## Verification

- The regression initially returned 8,192 for a positive 0.25 sample at a requested 6 dB gain, where the model gives 16,345. JavaScript dynarec, interpreter and Wasm now verify signed gain, both clamps, buffer boundaries, USB isolation, state restoration, and the automatic level ceiling, hold, attack, decay and noise gate.
- A MIPS ELF opened in the normal headless loader applied basic and extended initialization, read blocking PCM through both firmware libraries, verified unadjusted USB PCM and measured automatic gain on a quiet synthetic signal. The program completed on all three CPU backends.
- The production build, 1,314 unit tests and 12 serving tests passed. Seven captured PSP audio fixtures passed on each backend. The captured input fixture checks the API and timing with the default gain. The synthetic ELF verifies the amplitude changes.
- The pinned audit reports 435 pending pairs, comprising 332 unregistered pairs, three local placeholders and 100 partial implementations. The two user NIDs and four driver aliases now have explicit partial entries for the analog model.

## Investigation notes

- The analog firmware and WM8750 datasheet establish the gain mapping for `sceAudio`. The separate `sceUsbMic` initialization ABI remains unresolved.

## Execution metadata

- Date — 2026-12-29
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
