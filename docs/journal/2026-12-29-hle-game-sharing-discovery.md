# Discover Game Sharing hosts and track each transfer

## Problem

Game Sharing required the receiving player to type an invitation. The transfer gave the receiving player no persistent status, and the sender only saw a message. The PSP workflow discovers available titles and lists each title with the sender's nickname.

## Change

The Game Sharing entry below Dropbox subscribes to an independent topic in the existing serverless Ad Hoc directory. The receiver selects a title and player from live advertisements and requests that specific room. The host approves the request before the data channel sends the program. The existing game loader opens the received executable.

The host dialog shows progress for each accepting player from acknowledged byte counts. The receiver shows progress from validated chunks and can cancel the transfer. Worker dialogs pass progress updates through a message port while keeping the same controls and cancellation path as other PSP dialogs.

## Verification

Chromium discovered the European Bomberman release from its in-game sharing menu without an invitation, transferred a 7,937,696-byte PBP over a real WebRTC data channel using the local relay, and opened its title screen on the recipient. The host saw a successful guest result after the load receipt. A second transfer showed both progress bars at 16 percent. The journal screenshots use the same synthetic 5 MiB PSP fixture, viewport, and language in both builds.

![The synthetic sender still shows the invitation during transfer](images/2026-12-29-hle-game-sharing-discovery/before.png)

![The host shows the recipient and acknowledged transfer progress](images/2026-12-29-hle-game-sharing-discovery/after.png)

The build and seven focused tests passed. The focused tests used guest HLE entry points on all three CPU backends and checked exact progress for four receivers, rejection, and cancellation during receipt. The Chromium suite verified that signed advertisements add a game and player to the list and that withdrawal returns it to search. Both sides of the ordinary Ad Hoc pair matched the PSP transcripts. Four selected PSP captures also passed on each of the JavaScript dynarec, interpreter, and Wasm backends.

The shared program and a playable multiplayer handoff are separate checks. Physical PSP wireless interoperability, upload callbacks and older request layouts remain outside the verified path. Both utility exports remain partial. The reference audit lists 526 pending pairs in 102 libraries, with 290 explicit unimplemented registrations, 236 partial implementations, and zero unregistered candidates.

## Execution metadata

- Date: 2026-12-29
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
