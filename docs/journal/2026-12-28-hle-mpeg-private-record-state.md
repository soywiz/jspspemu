# Verify a partial MPEG private record through save-state serialization

## Verification

- The guest fixture saves after receiving only the first two bytes of a record's length. It then flushes the stream, overwrites the timestamp, restores the encoded state, and uses the ordinary guest imports to finish the packet on later ring writes. Both CPU engines retain the timestamp, resume the partial length calculation, copy the complete payload, and preserve the guard byte beyond it.
- Unit and server results were 1042/1042 and 12/12. The PSP captures `video/mpeg/avcdetail`, `video/mpeg/ringbuffer/destruct`, and `video/psmfplayer/basic` passed in the JavaScript JIT and interpreter. The destructor capture explicitly checks that null, invalid, repeated, and ordinary calls return zero while keeping the caller-owned descriptor unchanged. The ledger records that contract.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Model: gpt-6.2-sol
