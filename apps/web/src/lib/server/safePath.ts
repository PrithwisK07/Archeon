/**
 * Returns `next` only when it is a path on this site.
 * `@evil.example`, `//evil.example` and `/\evil.example` all change the host once
 * they are joined to an origin, so they fall back to the dashboard.
 */
export function safeNextPath(next: string | null, fallback = '/dashboard'): string {
  if (!next || !next.startsWith('/') || /[\\\u0000-\u001f]/.test(next)) return fallback;
  const base = 'https://archeon.invalid';
  try {
    const url = new URL(next, base);
    // "/.//evil.example" normalises to "//evil.example", so check the result as well.
    if (url.origin !== base || url.pathname.startsWith('//')) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
