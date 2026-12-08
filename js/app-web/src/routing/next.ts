/**
 * `next`, the page to come back to (Review Focus 1): a path of the app, by the backend's own rule (`paths.safe_next`),
 * tested against the same case table. A `next` only ever goes to the router's `navigate`.
 */
export const MAX_NEXT = 2000;

// Control characters (C0, DEL, C1), spaces of every kind, the line and paragraph separators, and the backslash:
// browsers drop or change some of them (a tab inside `/\t/evil` vanishes, leaving `//evil`).
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point.
const UNSAFE = /[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff\\]/;

/** `value` when it's a path of the app (one leading `/`, not `//`, no backslash, control or space character, at most
 * 2,000 characters); anything else becomes `/`. */
export function safeNext(value: string | null | undefined): string {
  if (!value?.startsWith('/') || value.startsWith('//')) return '/';
  if ([...value].length > MAX_NEXT || UNSAFE.test(value)) return '/';
  return value;
}

/** The sign-in page, coming back to `next` (nothing for the start page or a `next` that isn't a path of the app). */
export function signInPath(next: string): string {
  const safe = safeNext(next);
  return safe === '/' ? '/sign-in' : `/sign-in?${new URLSearchParams({ next: safe })}`;
}
