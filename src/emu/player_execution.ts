export function playerRenderScale(preference: string | null, coarsePointer: boolean) {
    const scale = Number(preference);
    return [1, 2, 3, 4].includes(scale) ? scale : coarsePointer ? 2 : 4;
}

export function playerAssetUrl(filename: string, base = document.baseURI,
                               script = document.querySelector<HTMLScriptElement>('script[src^="app.js"]')?.src) {
    const url = new URL(filename, base);
    const revision = script && new URL(script, base).searchParams.get('v');
    if (revision) url.searchParams.set('v', revision);
    return url;
}

// Unversioned servers reuse app.js and the two worker URLs. Reinstall their
// offline copy as a set even when only the bundled TypeScript has changed.
export function playerServiceWorkerUrl(buildDate: string, base?: string, script?: string) {
    const url = playerAssetUrl('service-worker.js', base, script);
    if (buildDate && !url.searchParams.has('v')) url.searchParams.set('build', buildDate);
    return url;
}

export function selectPlayerExecution(workersAvailable: boolean, preference: string | null, legacyGe: string | null) {
    if (!workersAvailable || preference === 'off') return 'main';
    return legacyGe === 'worker' ? 'renderer-worker' : 'split-workers';
}
