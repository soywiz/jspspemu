# Impose settings across firmware generations

## Change

- Linked nine firmware aliases from PPSSPP `29f0a23` to the existing parameter query, write and change-mask functions. The aliases cover the 3.95, 5.01, 6.00 and 6.30 firmware generations and share the same state through the existing driver library.
- Left six status NIDs and three `B497314D`-family NIDs unresolved. The former return success without setting status in PPSSPP. The latter clear an output word, with the operation still unidentified in the pinned references.

## Verification

- Two guest-stub tests reproduced the missing driver imports and then passed on JIT and interpreter. They cover all nine NIDs, settings shared between generations and consumption of the same change flags.
- Build, the 778-test Node suite and four paired PSP controller, power and utility-dialog fixtures passed. No hardware-output fixture imported the nine firmware-specific NIDs directly.
- The pinned audit reports 777 unresolved reference candidates, down from 786.

## Execution metadata

- Date: 2026-12-27
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
