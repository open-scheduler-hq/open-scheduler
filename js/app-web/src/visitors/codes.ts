/**
 * The code in a visitor's address: `/book#link=…`, a booking link, and `/visit#visit=…`, a visitor's own page (M10 spec
 * §6.5). This is the one place that reads it; the server's `visitors/codes.py` is the one that writes it.
 *
 * It stays in the address bar: the address is the visitor's way back, on a poster or in an email, and a reload or a
 * bookmark has to work. A fragment reaches no server, no log and no `Referer`, and the code goes on only in a request's
 * body. An emailed `#code=…` is another thing: used once, and taken out at once (routing/fragment.ts).
 */
import { useLocation } from 'react-router';

export type CodeKind = 'link' | 'visit';

/** The code of that kind in an address's fragment, or null. */
export function codeIn(hash: string, kind: CodeKind): string | null {
  return new URLSearchParams(hash.replace(/^#/, '')).get(kind) || null;
}

/** The code of that kind in the page's own address, or null. */
export function useAddressCode(kind: CodeKind): string | null {
  return codeIn(useLocation().hash, kind);
}
