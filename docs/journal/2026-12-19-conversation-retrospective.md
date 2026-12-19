# December 15–19 emulator work

These notes reconstruct the conversation from repository history, retained verification logs, and the reported game behavior. They group related steps so each entry can explain the regression or decision it records. A successful boot, a passing test case, and sustained gameplay are recorded separately.

## Compatibility, graphics, and verification

- [Puzzle Bobble Pocket and GE patches](2026-12-15-puzzle-bobble-ge-patches.md)
- [Puyo Pop Fever and Valhalla Knights startup media](2026-12-15-puyo-and-valhalla-startup-media.md)
- [Tekken startup and savedata dialogs](2026-12-15-tekken-startup-and-save-dialog.md)
- [Retail startup regressions](2026-12-16-retail-startup-regressions.md)
- [NeHe geometry and PSPTris framebuffer copies](2026-12-16-nehe-and-psptris-rendering.md)
- [WebGPU migration and regression verification](2026-12-16-webgpu-migration-and-verification.md)
- [No-boot PSP title triage](2026-12-18-retail-no-boot-triage.md)
- [Direct CHD streams and PSP-style overlays](2026-12-18-chd-and-psp-overlays.md)

## Performance and persistent state

- [Valhalla Knights in-game pacing and CPU work](2026-12-17-valhalla-scheduler-and-vfpu-performance.md)
- [Puyo Pop Fever menu and gameplay throughput](2026-12-17-puyo-pop-fever-throughput.md)
- [God of War menu, resident VRAM, and campaign transition](2026-12-17-god-of-war-resident-vram.md)
- [Tekken character assets and live save-state coverage](2026-12-19-tekken-assets-and-live-savestates.md)
- [Tekken combat profiling and worker experiments](2026-12-19-tekken-cpu-and-ge-worker-experiments.md)
- [CPU and GE workers in the browser player](2026-12-19-worker-player-integration.md)
- [Tekken Arcade round timing through the knockout](2026-12-19-tekken-arcade-round-timing.md)
- [Background dynarec generation in Tekken](2026-12-19-parallel-dynarec-experiment.md)
- [Default CPU and GE workers in the player](2026-12-19-default-player-workers.md)
- [Cold Tekken Arcade CPU and GE profile](2026-12-19-tekken-cold-cpu-profile.md)
- [Wasm register save states and Tekken warm-up](2026-12-19-wasm-register-state-and-tekken.md)
- [Player isolation headers and hosting verification](2026-12-19-player-isolation-headers.md)

## Execution metadata

- Date: 2026-12-19
- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)

## Prompts

1. `En el Agents indica que por cada paso crea un journal. Mira cómo se hacen los journals de vexascript y hazlo igual`
2. `Y haz journals con todo lo que has ido haciendo en esta conversación larga`
