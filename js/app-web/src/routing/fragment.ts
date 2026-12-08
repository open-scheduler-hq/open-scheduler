/**
 * An emailed code (`…/reset-password#code=…`, CLAUDE.md §4.9): `main.tsx` takes it before anything else runs, so it
 * leaves the address bar and the history at once (`replaceState`, no new entry), and is sent only in a request's body.
 */
let captured: string | null = null;

/** Take `#code=…` out of the address into the holder; a fragment without a code is left alone. */
export function captureFragmentCode(): void {
  captured = null;
  const { hash, pathname, search } = window.location;
  if (!hash.startsWith('#')) return;
  const params = new URLSearchParams(hash.slice(1));
  if (!params.has('code')) return;
  window.history.replaceState(window.history.state, '', `${pathname}${search}`);
  captured = params.get('code') || null;
}

/** The captured code, once; then null. */
export function takeCapturedCode(): string | null {
  const code = captured;
  captured = null;
  return code;
}
