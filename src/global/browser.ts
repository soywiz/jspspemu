// Chromium reports AppleWebKit/537.36 for compatibility. WebKit itself
// uses the newer build numbers, including in embedded views and workers.
export function isWebKit(userAgent = globalThis.navigator?.userAgent ?? '') {
    return Number(/\bAppleWebKit\/(\d+)/.exec(userAgent)?.[1]) >= 600;
}
