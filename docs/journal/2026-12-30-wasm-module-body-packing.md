# Write Wasm block bodies directly into the module

## Investigation

Captured 244 compiler requests while opening the European MediEvil disc and restoring the Crypt at guest vblank 44,900 in headless WebKit. The requests contained 3,735 regions, 120,611 guest instruction words and 18,910 entry points. Replayed those same requests without an emulator or GPU. In a Node CPU profile, the block emitter, module packer and linker took about 1.28 seconds of self time across 16 passes. The previous packer appended the entry guard to a new array and copied the entire result again when adding the linked exits.

## Change

Keep the entry guard and emitted instruction body in separate arrays. Recompute the linked exits from the current module's blocks and write all three parts into the final byte buffer. Emit the same function and section lengths. A block body can still be reused when cache invalidation forces a different link target index. The SIMD emission test now looks for its opcode in the instruction body. Its old assertion failed because it inspected the former combined array. The compiler source change also advances the browser artifact fingerprint, which causes existing entries for the previous fingerprint to be rebuilt on demand.

## Compiler replay

Both builds emitted 244 valid modules totaling 6,016,268 bytes. The bytes and entry lists matched in order for every module. The same captured requests also produced identical validated outputs with the scalar memory bus, observed instruction fetches and tail links disabled. The Node timing isolated emission from engine compilation. The WebKit replay ran in a browser worker. It measured both emission alone and elapsed time through actual WebAssembly compilation.

| Fixed input, first pass in a fresh process | Control | Direct packing |
| --- | ---: | ---: |
| Node emission | 303–308 ms | 243–245 ms |
| WebKit emission | 238–243 ms | 178–180 ms |
| WebKit emission and engine compilation | 280–284 ms | 224–226 ms |

## Game replay

Compared fresh and repeated 140-vblank runs at 4× Apple WebGPU with Wasm in a separate worker, dedicated compilation, native-size textures and display post-processing disabled. Started each run at the same local Crypt state, with forward input during guest vblanks 40–129. Each run presented 138 images and generated zero JavaScript dynarec regions or Wasm errors.

| Engine and mode | Longest cold interval, control / direct packing | Warm presented FPS, control / direct packing |
| --- | ---: | ---: |
| WebKit, normal | 199–207 / 186–190 ms | 58.94–58.98 / 58.99–59.01 |
| WebKit, turbo | 196–199 / 182–183 ms | 71.03–72.99 / 74.61–75.24 |
| Chromium, normal | 195 / 178 ms | 59.06 / 59.09 |
| Chromium, turbo | 185 / 169 ms | 92.99 / 94.55 |

The central gameplay area matched in the warmed Chromium captures. The warmed WebKit comparisons differed by at most three pixels out of 594,000. Some cold WebKit captures showed different animation poses at the endpoint in both builds. The byte comparison independently checks the emitted instructions. This replay still has a visible first-restore hitch, and installed Safari remains untested for this change.

## Verification

The production build, 1,755 unit tests and 14 server checks passed on `f6c94e25` with the change. Eight PSP integration cases passed in each backend, covering integer arithmetic, branch targets, delay slots, instruction-cache changes and VFPU instructions. The full Wasm integration run was still in progress at publication, with the full interpreter run queued behind it.

## Execution metadata

- Date `2026-12-30`
- Provider OpenAI
- Exact model `Unavailable (not exposed by runtime)`
