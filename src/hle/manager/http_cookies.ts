import {Cookie, CookieJar, type SerializedCookieJar} from 'tough-cookie';

const maxCookieLength = 4096;
const maxCookies = 128;
const latestDate = 8.64e15;

export function receiveHttpCookies(state: SerializedCookieJar | undefined, url: URL, fields: string[], now: Date) {
    const jar = state ? CookieJar.deserializeSync(state) : new CookieJar(undefined, {allowSecureOnLocal: false});
    for (const field of fields) {
        if (field.length > maxCookieLength) continue;
        const cookie = Cookie.parse(field);
        if (!cookie) continue;
        // Convert Max-Age to an absolute deadline using the PSP clock. Reads must not extend it.
        if (cookie.maxAge !== null) {
            const expiry = cookie.expiryTime(now);
            cookie.expires = expiry === Infinity ? 'Infinity' : new Date(Math.max(0, Math.min(expiry ?? 0, latestDate)));
            cookie.maxAge = null;
        }
        jar.setCookieSync(cookie, url, {ignoreError: true, now});
    }
    const saved = jar.serializeSync();
    saved.cookies = saved.cookies.filter(cookie => !isExpiredHttpCookie(cookie.expires, now)).slice(-maxCookies);
    return saved;
}

function isExpiredHttpCookie(expires: unknown, now: Date) {
    return typeof expires === 'string' && expires !== 'Infinity' && Date.parse(expires) <= now.getTime();
}

export function httpCookieHeader(state: SerializedCookieJar | undefined, url: URL, now: Date) {
    if (!state?.cookies.length) return undefined;
    const jar = CookieJar.deserializeSync(state);
    return jar.getCookiesSync(url, {expire: false, sort: true})
        .filter(cookie => (cookie.expiryTime() ?? Infinity) > now.getTime())
        .map(cookie => cookie.cookieString()).join('; ');
}
