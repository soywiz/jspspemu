# Connect the emulated microphone with its first PCM block ready

## Problem

The browser announced the microphone as connected as soon as it attached the audio worklet to the graph. The guest could start recording before the worklet supplied its first audio block. A Chrome regression test with a synthetic media track reproduced that ordering without using a physical microphone.

## Change

Mark the first PCM packet as a connection packet. The emulator queues its samples before notifying guest code that the microphone is connected. Keep that marker when the CPU worker is busy and the player combines or trims queued samples. Disconnects continue through the existing control message, and the token still guards against late packets from a previous microphone request.

## Verification

The Chrome regression failed against the previous sender and passed with the connection carried in the first nonempty PCM packet. The CPU test reads a sample directly from the connection callback. The player test covers the first two blocks being merged while a worker reply is pending. The build, 1,842 unit tests and 15 server checks passed. The PSP `audio/sceaudio/input` autotest passed with explicit Wasm.

Restored the Basic Conversation checkpoint in the European TalkMan build and sent a local synthetic “Hola” through the actual browser worklet, CPU-worker port and guest capture code. The run received 155 audio blocks, including exactly one connection marker on its first 1,024-sample block. Fourteen guest capture blocks contained the synthetic phrase. It advanced 210 guest VBlanks in 3.50 seconds with 104 presented images and a maximum interval of 31.34 ms. It generated zero JavaScript dynarec compilations and reported zero Wasm failures. This verifies sample delivery to the game. Speech recognition and a translated response were outside this check.

## Execution metadata

- Date: 2027-01-02
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
