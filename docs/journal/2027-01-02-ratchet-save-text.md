# Display Ratchet & Clank save titles without trailing data

## Reproduction and change

The European release of Ratchet & Clank: Size Matters (`UCES00420`) created a new Pokitaru save in desktop Chrome. The save completed, but its title and subtitle displayed extra characters ending in `ENTR`. The guest's strings contain the bytes `C0 80` between the UTF-8 titles and that suffix. A strict UTF-8 decode rejected the entire field and fell through to the legacy display path. The byte pair encodes NUL in modified UTF-8. [Modified UTF-8 byte encoding](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/io/DataInput.html#modified-utf-8)

The PSF display decoder recognizes this terminator when the preceding text decodes as UTF-8. The PSF parser keeps the original bytes for metadata updates and continues to decode legacy text. The regression checks the malformed terminator, a Shift JIS title, byte-preserving updates and a mixed invalid field. The initial test expected the nonfatal Shift JIS result for the mixed field. The decoder uses strict Shift JIS and then reads the raw bytes, so the final fixture explicitly exercises that path.

## Save dialog verification

Both crops show the completion dialog for a new save in the first slot on the same European disc with Chrome, 4× Apple WebGPU, xBRZ and dedicated Wasm. The timestamps reflect the two separate saves. The corrected browser run asserted the exact title, subtitle and completion message, with zero JavaScript dynarec compilations and zero Wasm failures.

![Save title and subtitle with trailing characters](images/2027-01-02-ratchet-save-text/before.png)

![Save title and subtitle displayed correctly](images/2027-01-02-ratchet-save-text/after.png)

The focused regression failed on the parent. The web build, all 1,843 unit tests, 15 serving checks and the Wasm PSP autosave fixture passed. The serving checks first hit the sandbox's loopback restriction and passed when run with local bind access.

## Playable Pokitaru route

Reached the beach after dismissing the Memory Stick message. At normal speed, the initial 600-VBlank drive reached 59.23 guest VBlanks/s with 290 game frames and a 171.79 ms maximum. Three fresh Chrome contexts restored the local checkpoint at VBlank 6,212, repeated the same movement, jump and attack controls, and compiled Wasm on demand.

| Scale | Presented game FPS | Guest VBlanks/s | Lowest guest rate after the first 120 VBlanks | Longest cold interval |
| --- | ---: | ---: | ---: | ---: |
| 4× first | 28.71 | 59.19 | 59.08 | 132.35 ms |
| 4× second | 28.17 | 59.11 | 59.38 | 141.54 ms |
| 1× | 29.39 | 59.37 | 59.84 | 102.82 ms |

The beach usually presents one game frame every two VBlanks. The three restores used the dedicated compiler and reported zero JavaScript dynarec compilations and zero Wasm failures. One earlier fast-forward transition into the level spent 414.91 ms in a single VBlank. Its first-use cause and later routes remain open.

## Execution metadata

- Date 2027-01-02 (CET)
- Provider OpenAI Codex
- Model Unavailable (not exposed by runtime)
