# Persist offline ad hoc subscriptions in Naruto Shippuden: Ultimate Ninja Impact

## Problem

The European release reached the title at 30 FPS on a fresh browser launch. Its initial missing-options dialogs allowed continuing without the optional installation. The slot picker showed a saved state, but saving at the title or the first message only kept it in the current session. A new launch had no file.

## Investigation and change

An instrumented worker located the unsupported function at `sceNetAdhoc/_modules/0/remotePackets/signal/callbacks/0`. The game initializes networking even in single-player mode. Simply skipping callbacks would disconnect restored modules from their signals and prevent cancellation. Registered the packet, peer and PDP listeners with the existing state callback registry. The restored PDP listener resolves its socket through the restored module and ID.

## Verification

A new regression failed to serialize the PDP listener before the change. It restores into a separate emulator, receives a saved packet and a new packet in sequence, terminates ad hoc and checks that cancellation affects only the restored network. Build, 354 unit tests and 14 PSP ad hoc cases passed.

In an isolated browser profile, slot 2 saved at the options notice. A fresh launch loaded slot 3 at the title, accepted a name, visited the story map and entered the first 3D mission. Slots 4 and 5 saved during the field tutorial. Movement and jumping advanced the tutorial.

## Remaining risk

The active network relay restriction still applies. These checks cover offline initialization and idle PDP subscriptions. They do not establish support for all in-flight network waits. The character outline in the field showed isolated black dots, tracked separately.

## Execution metadata

- Date: 2026-12-20
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
