# Measure MediEvil Graveyard combat at 4×

## Gameplay verification

Completed Dan’s Crypt in the isolated Chrome profile and proceeded into the Graveyard. Picked up the short sword, fought zombies beyond the first gate, and stored a local test checkpoint in slot 5. The European release was running on the shared WebAssembly backend with the speed cap enabled and a WebGPU backing store of 2048 × 1088.

The rounded player readout was predominantly 60 FPS during the fight. It briefly showed 53 FPS during the first pass and 52 FPS just after a manual state restore. Chrome displayed the enemies and gameplay continued without an emulator error dialog. Later Graveyard encounters and later levels remain unverified.

## Repeatable replay

Replayed 480 guest vblanks after loading slot 5 in two fresh workers, then reloaded the checkpoint once in each worker. The replay issued the same movement and attack inputs on the same guest vblanks. Both already warmed runs presented 480 frames in 8.00 s. Fresh workers reported 481 presentations in 9.05 s. The first 60 vblanks alone took 2.01 s in both fresh workers.

The fresh replays constructed 5,606–5,648 JavaScript regions. Generating and constructing those functions took 710–714 ms and the synchronous Wasm emission took another 250–252 ms. The warm replays spent 42–45 ms on JavaScript generation and construction and approximately 3 ms emitting Wasm. The measured GE command time across the full sequence was 840–841 ms cold and 829–877 ms warm.

## Deferred compilation trial

Tested delaying Wasm generation for each region until its second JavaScript entry. This cut the number of Wasm generation calls to 4,846–4,851, but cold Wasm emission still took 237–238 ms. The trial generated 5,906–5,923 JavaScript regions during the first replay. The full sequence took 9.03–9.05 s cold and 8.00 s once warmed. Given the overlapping times and the need to retain decoded regions while waiting for a second entry, discarded the prototype.

## Execution metadata

- Date · 2026-12-28
- Provider · OpenAI
- Model · Unavailable (not exposed by runtime)
