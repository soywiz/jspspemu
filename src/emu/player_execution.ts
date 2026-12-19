export function selectPlayerExecution(workersAvailable: boolean, preference: string | null, legacyGe: string | null) {
    if (!workersAvailable || preference === 'off') return 'main';
    return legacyGe === 'worker' ? 'renderer-worker' : 'split-workers';
}
