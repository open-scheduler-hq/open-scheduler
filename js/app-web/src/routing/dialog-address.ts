/**
 * The address of a dialog over its page: `?item=new`, `?item=<id>` (`useQueryDialog`), or `…/webhooks/new`,
 * `…/webhooks/<id>` under a list (`useRouteDialog`). Opened from the page, Back closes it, and closing it goes back
 * that one step. An address opened by itself (a bookmark, a link of another page or a guide) has the page under it, not
 * before it: closed, it becomes the page's own.
 *
 *     const item = useQueryDialog('item', ['place']);
 *     <Button component={Link} {...item.link('new', { place: id })}>…</Button>
 *     {item.value && <FormDialog onClose={item.close} …>}
 *
 * For `useRouteDialog` the list and its dialog are one route with a last part that may be missing, so the list stays
 * drawn: `<Route path="webhooks/:webhook?" element={<WebhooksPage />} />` and `useRouteDialog('webhook')`. Where the
 * entries have routes of their own, the list's is `workspaces/new?`, with `useNewDialog()`.
 */
import { useContext, useEffect, useMemo, useRef } from 'react';
import {
  type Location,
  UNSAFE_NavigationContext,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useSearchParams,
} from 'react-router';

export interface DialogAddress {
  /** What the address opens: `new`, or the id of the one that is edited; null when it opens nothing. */
  value: string | null;
  /** For a `Link`, or a button that is one, on this page: opens it, with `more` in the query. */
  link(value: string, more?: Readonly<Record<string, string>>): { to: string; state: { over: true } };
  open(value: string, more?: Readonly<Record<string, string>>): void;
  close(): void;
}

/** `path?query`, without a "?" that nothing follows. */
function address(path: string, query: URLSearchParams): string {
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

function useAddress(
  value: string | null,
  withValue: (location: Location, value: string) => [path: string, query: URLSearchParams],
  without: (location: Location) => [path: string, query: URLSearchParams],
): DialogAddress {
  const location = useLocation();
  const navigate = useNavigate();
  /** The step of the history that was closed, and what it opened: a second call finds it gone already. */
  const closed = useRef<{ key: string; value: string } | null>(null);
  const link: DialogAddress['link'] = (next, more = {}) => {
    const [path, query] = withValue(location, next);
    for (const [name, given] of Object.entries(more)) query.set(name, given);
    // What is before it is the page: `close` goes back there.
    return { to: address(path, query), state: { over: true } };
  };
  const close = () => {
    if (value === null || closed.current?.key === location.key) return;
    closed.current = { key: location.key, value };
    if ((location.state as { over?: unknown } | null)?.over === true) navigate(-1);
    else navigate(address(...without(location)), { replace: true });
  };
  const wentBack = useNavigationType() === 'POP';
  const again = useRef(close);
  again.current = close;
  useEffect(() => {
    const last = closed.current;
    if (!last || last.key === location.key) return;
    // It has closed. The browser's Forward leads to the same step, which can then be closed again.
    closed.current = null;
    // A link pressed twice before it was drawn (a double click) made two steps: the one before opens the same.
    // (Where the page wrote its own query meanwhile, the step back is still to come.)
    if (wentBack && last.value === value) again.current();
  }, [location.key, value, wentBack]);
  return {
    value,
    link,
    open(next, more) {
      const { to, state } = link(next, more);
      navigate(to, { state });
    },
    close,
  };
}

/** The dialog that `?name=` opens; `more`: what else in the query belongs to it, and goes with it. */
export function useQueryDialog(name: string, more: readonly string[] = []): DialogAddress {
  const without = ({ pathname, search }: Location): [string, URLSearchParams] => {
    const query = new URLSearchParams(search);
    for (const each of [name, ...more]) query.delete(each);
    return [pathname, query];
  };
  return useAddress(
    new URLSearchParams(useLocation().search).get(name) || null,
    (location, value) => {
      const [path, query] = without(location);
      query.set(name, value);
      return [path, query];
    },
    without,
  );
}

/** The dialog that the last part of the path opens, a parameter of the route that may be missing (`:webhook?`). */
export function useRouteDialog(param: string, more: readonly string[] = []): DialogAddress {
  return usePathDialog(useParams()[param] ?? null, more);
}

/** The one dialog that adds an entry, `new`, where the route's last part is that word itself (`new?`). */
export function useNewDialog(): DialogAddress {
  return usePathDialog(/\/new\/*$/.test(useLocation().pathname) ? 'new' : null, []);
}

/** `value`: the last part of the path, when it opens a dialog. */
function usePathDialog(value: string | null, more: readonly string[]): DialogAddress {
  const without = ({ pathname, search }: Location): [string, URLSearchParams] => {
    const query = new URLSearchParams(search);
    for (const each of more) query.delete(each);
    const path = pathname.replace(/\/+$/, '');
    return [value === null ? path : path.slice(0, path.lastIndexOf('/')), query];
  };
  return useAddress(
    value,
    (location, next) => {
      const [path, query] = without(location);
      return [`${path}/${encodeURIComponent(next)}`, query];
    },
    without,
  );
}

/** The details of a booking over the page that lists it (pages/details-over.tsx); any page of an organization has them. */
export const useBookingDialog = (): DialogAddress => useQueryDialog('booking', ['series']);

/** Those of an item, a room or a person; a booking's may stand over them. */
export const useResourceDialog = (): DialogAddress => useQueryDialog('resource', ['booking', 'series']);

/** Those of a series. */
export const useSeriesDialog = (): DialogAddress => useQueryDialog('series', ['booking']);

/** What stands over a page of an organization in its query, whichever page it is (pages/details-over.tsx). */
const DETAILS = ['resource', 'booking', 'series'];

/** `next` with the details that stand in `now`, and no others. */
function withDetailsOf(now: URLSearchParams, next: URLSearchParams): URLSearchParams {
  const written = new URLSearchParams(next);
  for (const name of DETAILS) {
    const value = now.get(name);
    if (value === null) written.delete(name);
    else written.set(name, value);
  }
  return written;
}

export type PageQuery = readonly [
  query: URLSearchParams,
  /**
   * With a function, the next one is made from what was written last, which may not be drawn yet. `kept` goes into the
   * page's step of the history, beside what it holds already, and not into the address (kept-search.ts).
   */
  write: (next: URLSearchParams | ((now: URLSearchParams) => URLSearchParams), kept?: object) => void,
];

/** `query` with what was chosen: a name without a value goes. */
export function withChosen(query: URLSearchParams, chosen: Readonly<Record<string, string | undefined>>) {
  const next = new URLSearchParams(query);
  for (const [name, value] of Object.entries(chosen)) {
    if (value) next.set(name, value);
    else next.delete(name);
  }
  return next;
}

/**
 * Where the browser is by now. A new address is its own at once, but the page stays drawn, and goes on working, until
 * React has drawn the next one: React Router tells pages only what is drawn; its history knows better.
 * (Both name the same path only while the router has no `basename`, as in main.tsx. A router whose history doesn't say
 * where it is would answer with what is drawn; none of ours is one.)
 */
function useNow(): () => Location {
  const drawn = useLocation();
  const history = useContext(UNSAFE_NavigationContext).navigator as { location?: Location };
  return () => history.location ?? drawn;
}

/**
 * Whether the person has left a page, or this part of it, by the time something it waited for is there: it must not
 * lead them anywhere then.
 */
export function useLeft(): () => boolean {
  const { pathname } = useLocation();
  const now = useNow();
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  return () => gone.current || now().pathname !== pathname;
}

/**
 * A page's own query (its view, its filters), written in place of the one before. A page that is being left writes
 * nothing more: it would call the person back. Details that stand over the page
 * stay, whatever the page writes, also those that open or close at that moment, and closing them still goes back the
 * one step. What was written meanwhile stands on the details' own step: it is written again on the one that is left.
 */
export function usePageQuery(): PageQuery {
  const [query, setQuery] = useSearchParams();
  const { pathname } = useLocation();
  const now = useNow();
  const led = useNavigationType() === 'PUSH';
  const over = DETAILS.some((name) => query.has(name));
  /** The last that was written under details. */
  const under = useRef<URLSearchParams | null>(null);
  // A link led to the page anew.
  if (led && !over) under.current = null;
  const text = String(under.current ? withDetailsOf(query, under.current) : query);
  const behind = text !== String(query);
  /** Writes what `make` makes of the page's query as it is by now, on the step the browser is at. */
  const put = (make: (now: URLSearchParams) => URLSearchParams, kept?: object) => {
    const { pathname: path, search, state } = now();
    if (path !== pathname) return;
    const there = new URLSearchParams(search);
    const written = withDetailsOf(there, make(under.current ? withDetailsOf(there, under.current) : there));
    under.current = over || DETAILS.some((name) => there.has(name)) ? written : null;
    setQuery(written, { replace: true, state: kept ? { ...state, ...kept } : state });
  };
  useEffect(() => {
    if (behind) put(() => new URLSearchParams(text));
    else if (!over) under.current = null;
  });
  const write: PageQuery[1] = (next, kept) => put(typeof next === 'function' ? next : () => next, kept);
  return [useMemo(() => new URLSearchParams(text), [text]), write];
}
