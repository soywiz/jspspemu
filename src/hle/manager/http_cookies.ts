import {Cookie, CookieJar, type SerializedCookie, type SerializedCookieJar} from 'tough-cookie';

const maxCookieLength = 4096;
const maxCookies = 128;
const latestDate = 8.64e15;

function newCookieJar() { return new CookieJar(undefined, {allowSecureOnLocal: false}); }

export function receiveHttpCookies(state: SerializedCookieJar | undefined, url: URL, fields: string[], now: Date) {
    const jar = state ? CookieJar.deserializeSync(state) : newCookieJar();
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

export function persistentHttpCookies(cookies: SerializedCookie[], now: Date) {
    return cookies.filter(cookie => typeof cookie?.expires === 'string' && Date.parse(cookie.expires) > now.getTime());
}

export function loadHttpCookies(state: SerializedCookieJar | undefined, saved: unknown, now: Date) {
    if (saved === undefined) return state;
    if (!Array.isArray(saved) || saved.length > maxCookies) throw new TypeError('Invalid system cookie store');
    const base = state ?? newCookieJar().serializeSync();
    const entries = new Map<string, SerializedCookie>();
    const activeCookies = base.cookies.filter(cookie => !isExpiredHttpCookie(cookie.expires, now));
    for (const cookie of [...persistentHttpCookies(saved, now), ...activeCookies]) {
        entries.set(JSON.stringify([cookie.domain, cookie.path, cookie.key]), cookie);
    }
    return CookieJar.deserializeSync({...base, cookies: Array.from(entries.values()).slice(-maxCookies)}).serializeSync();
}
