# Control AC battery charging through Power and Syscon

## Problem

The battery model used one Boolean for AC supply and effective charging. Its Power status query could not report a nested charging prohibition. The 6.60 firmware keeps a Power prohibition count and uses a five-second guest alarm to permit charging when the final prohibition is released. The underlying Syscon calls directly control the charger. [Power battery worker](https://github.com/uofw/uofw/blob/master/src/kd/power/battery.c) · [Syscon command implementation](https://github.com/uofw/uofw/blob/master/src/syscon/syscon.c)

## Change

The Power and Syscon driver imports now control the virtual AC charger from five operations exposed under ten original and 6.60 library/NID pairs. The Power layer reports a prohibition immediately, cancels a pending permission if charging is prohibited again, and restores the charger on the guest clock once all prohibitions are released. The equivalent Syscon calls act immediately at the charger. Older host battery producers still supply the existing charging Boolean. A producer can also report AC separately, including when a full battery has stopped drawing charge. USB charging resumes after the AC supply is disconnected on the supported model. [Original and 6.60 aliases](https://github.com/TheOfficialFloW/Adrenaline/blob/master/cef/systemctrl/nid_table.h)

## Verification

- The guest fixture failed in both JavaScript JIT and interpreter because the original charging prohibition import was missing. The regression exercises nested prohibitions, an extra release, timer cancellation, both sets of NIDs, reconnection, and the difference between a connected AC adapter and a charging battery. The existing USB fixture exercises AC precedence on both emulated models. The emulator's in-memory save and restore also replays the pending charger timer. Direct persistent encoding of the synthetic fixture encountered a host Media Engine timer, so this check covers the in-memory restore.
- An ELF loaded by the normal headless entry point observed AC charging, prohibition, the delayed release, and restored charging in JavaScript JIT, interpreter and Wasm. It waited via the guest ThreadMan import.
- The captured PSP cases `power/power`, `power/freq`, `power/volatile/lock`, `power/volatile/trylock`, and `power/volatile/unlock` passed in all three backends.
- Before the concurrent Wasm rebase, the production build and 1,154 unit tests passed. The serving suite passed all 12 checks with loopback permission. The first sandboxed run blocked the listener bind.
- The published `46cd6106` revision passed the production build, all 1,156 unit tests, all 12 serving tests, the headless charging ELF, and the five captured PSP cases in each CPU backend.
- The pre-rebase `487bebce` revision passed all 811 JavaScript JIT integration cases across six Deno WebGPU shards, including the paired networking tests. The published revision adds concurrent Wasm VFPU and call-target changes, which were present for the targeted verification above.

## Remaining checks

The virtual charger updates at the five-second alarm. The firmware additionally polls the electrical state on its battery worker. Battery-removal detection, the firmware's internal USB charging transition code, and the extra polling delay have no corresponding hardware capture in this batch. The Power status entry remains partial. The pinned audit still reports 368 unregistered pairs, 10 local placeholders, and 29 partial implementations. Both references lack working handlers for the newly modeled controls.

## Execution metadata

- Date — 2026-12-28
- Provider — OpenAI
- Model — gpt-6.2-sol
