# Check persisted states across the three CPU backends

## Question

If guest dispatch stops at a safe boundary, why would a save slot depend on which CPU executes the next instruction?

## Findings

At `75aad55d`, [the emulator](../../src/emu/emulator.ts) takes the snapshot at `atStateBoundary` and includes the backend in the game key used for both slot lookup and file validation. The [state serializer](../../src/emu/persistent_state.ts) keeps the instruction cache and CPU configuration external. It reuses the destination runtime and checks translated code against restored memory. The file also describes how the runtime's buffers and views connect to each other. These connections differ between backends.

## Verification

A temporary Node probe launched `data/samples/displayWait.prx`, saved slot 3, then read the persisted bytes into a fresh emulator for each destination. Only the probe used a common game key to isolate the format from slot lookup. Successful restores retained the marker `0x76543210` at `0x09001000`, the guest PC `0x088049F0` and the selected destination backend.

Both ordinary and shared memory gave the same results.

| Saved with | JavaScript dynarec | Interpreter | Wasm |
| --- | --- | --- | --- |
| JavaScript dynarec | Restored | Restored | Rejected |
| Interpreter | Restored | Restored | Rejected |
| Wasm | Rejected | Rejected | Restored |

With ordinary [RAM](../../src/core/memory.ts), the serializer expected a buffer of 167,837,700 bytes on the JS side and 167,903,232 bytes for page-aligned Wasm memory. With shared RAM, the destination lacked the matching [CPU register storage](../../src/core/cpu/cpu_core.ts) at `rootCpuState.gpr_f.buffer` or `rootCpuState.wasmRegisters`. Removing the backend suffix alone would expose incompatible files.

## Limits

This checks a single sample through the persisted format. Broader portability would require restoring guest RAM and register values into the destination layout and handling conflicting legacy slots. The test left existing slots, keys and file formats unchanged.

## Prompts

> me pregunto por qué en los savestates es relevante si estamos en intérprete dynarec o wasm? en principio no se guarda cuando la cpu está en suspensión y luego simplemente los threads tienen sus PC etc.?

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
