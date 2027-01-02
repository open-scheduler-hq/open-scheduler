/**
 * A plan's saved views as the reader has them (M12 spec §4.2, §5.1): which there are, which is chosen and what was
 * changed in it since, kept in the browser (view-state.ts), and the requests that save, change and delete one. They
 * are read with the plan, and again whenever its stream says that one of them changed.
 */
import { networkProblem, type Problem, retryDelay } from '@open-scheduler/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ORGANIZATION_HEADER } from '../../api/connection';
import { ApiProblem, problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useClients } from '../../session/session';
import { ONE_PLAN } from './data';
import type { ViewSettings } from './rows';
import { changedBy, type Kept, keep, NOTHING, passes, readKept } from './view-state';

type Schemas = components['schemas'];

export type SavedView = Omit<Schemas['PlanViewOut'], 'settings'> & { settings: ViewSettings };
export type ViewPatch = { name?: string; shared?: boolean; settings?: ViewSettings };

const VIEWS = `${ONE_PLAN}/views` as const;
const ONE_VIEW = '/v1/plugins/products/gantt/views/{view_id}';
const NAME_TAKEN = 'products.gantt_view_name_taken';

/** The browser's storage; null where reading it throws. */
function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** No answer, or one that says nothing of the request itself: it is sent again (as plan-store.ts has it). */
const unanswered = ({ status }: Problem) => status === 0 || [408, 429, 502, 503, 504].includes(status);

const nextTry = (attempt: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(go, retryDelay(attempt));
    function go() {
      clearTimeout(timer);
      window.removeEventListener('online', go);
      resolve();
    }
    window.addEventListener('online', go);
  });

/** What came of a request that was kept: gives the answer, or throws what refused it. */
export type Given<T> = () => T;

/**
 * The answer to `request`, or `'kept'` without a connection: then it is sent again until there is one, and `late` gets
 * what comes of it. `request` is told whether it was sent before, as it may have been carried out.
 */
export async function sendOn<T>(
  request: (again: boolean) => Promise<T>,
  late: (given: Given<T>) => void,
): Promise<T | 'kept'> {
  const lost = (error: unknown) => {
    const { problem, handled } = problemOf(error);
    return !handled && unanswered(problem);
  };
  try {
    return await request(false);
  } catch (error) {
    if (!lost(error)) throw error;
  }
  const leaving = (event: BeforeUnloadEvent) => event.preventDefault();
  window.addEventListener('beforeunload', leaving);
  void (async () => {
    for (let tries = 1; ; tries += 1) {
      await nextTry(tries);
      try {
        const answer = await request(true);
        return late(() => answer);
      } catch (error) {
        if (!lost(error)) {
          return late(() => {
            throw error;
          });
        }
      }
    }
  })().finally(() => window.removeEventListener('beforeunload', leaving));
  return 'kept';
}

export interface Views {
  /** `failed`: they couldn't be read, so what is chosen isn't known. */
  phase: 'loading' | 'ready' | 'failed';
  /** The shared ones first, then the reader's own, each by their names. */
  list: readonly SavedView[];
  kept: Kept;
  /** The one that was chosen is gone, as somebody deleted it: what was changed in it. Null: it's there. */
  gone: Kept['changed'] | null;
  /** One is chosen and couldn't be read: until it is, `kept` is the plan as it is, and what is changed then is not kept. */
  unread: boolean;
  /** Chooses, and keeps what was changed. */
  keep(next: (now: Kept) => Kept): void;
  read(): void;
  add(body: { name: string; shared: boolean; settings: ViewSettings }, again: boolean): Promise<SavedView>;
  change(id: string, body: ViewPatch): Promise<SavedView>;
  remove(id: string): Promise<void>;
}

/** `kept` as it is once the views are `list`: what somebody saved meanwhile is no change any more. */
function settled(kept: Kept, list: readonly SavedView[]): Kept {
  const chosen = list.find(({ id }) => id === kept.view);
  return chosen ? { ...kept, changed: changedBy(chosen.settings, kept.changed, {}) } : kept;
}

/** As the server lists them: the shared ones first, each kind by its names. */
function inOrder(list: readonly SavedView[]): SavedView[] {
  const key = ({ shared, name, id }: SavedView) => [shared ? '0' : '1', name.toLowerCase(), id];
  return [...list].sort((a, b) => {
    const [one, other] = [key(a), key(b)];
    const at = one.findIndex((part, n) => part !== other[n]);
    return at < 0 ? 0 : (one[at] ?? '') < (other[at] ?? '') ? -1 : 1;
  });
}

/** The settings as they are in the page: the server has the parts as texts that it doesn't know. */
const viewOf = (view: Schemas['PlanViewOut']): SavedView => view as SavedView;

export function useViews(planId: string, user: string): Views {
  const { products, connection } = useClients();
  const [read, setRead] = useState<{ phase: Views['phase']; list: readonly SavedView[] }>({
    phase: 'loading',
    list: [],
  });
  const [mine, setMine] = useState<{ kept: Kept; gone: Views['gone'] }>(() => ({
    kept: readKept(storage(), user, planId),
    gone: null,
  }));
  const { kept, gone } = mine;
  const setKept = useCallback((next: (now: Kept) => Kept) => setMine((now) => ({ ...now, kept: next(now.kept) })), []);
  /** In the place of what is kept while the chosen view can't be read: that one waits as it was. */
  const [aside, setAside] = useState<Kept | null>(null);
  const unread = read.phase === 'failed' && kept.view !== null;
  /** The last reading: an older one says nothing any more. */
  const reading = useRef(0);
  const there = useRef(true);
  useEffect(() => {
    there.current = true;
    return () => {
      there.current = false;
    };
  }, []);

  const widths = kept.widths;
  const change = useCallback(
    (next: (now: Kept) => Kept) => {
      if (unread) return setAside((now) => next(now ?? { ...NOTHING, widths }));
      setMine((now) => {
        const then = next(now.kept);
        // Another zoom is no answer to what happened to the view; another filter is.
        return { kept: then, gone: passes(now.kept, then) ? now.gone : null };
      });
    },
    [unread, widths],
  );
  useEffect(() => keep(storage(), user, planId, kept), [user, planId, kept]);

  const requests = useMemo(() => {
    const organization = connection.organization();
    const headers = organization === null ? {} : { [ORGANIZATION_HEADER]: organization };
    const path = { plan_id: planId };
    const { person } = connection;
    /** What waited for the connection is nothing for whoever signed in meanwhile. */
    const same = () => {
      const now = connection.person;
      if (now !== null && now !== person) throw new ApiProblem(networkProblem(null), true);
    };
    const all = async () => (await unwrap(products.GET(VIEWS, { params: { path }, headers }))).items.map(viewOf);
    return {
      all,
      add: async (body: Parameters<Views['add']>[0], again: boolean) => {
        same();
        try {
          return viewOf(await unwrap(products.POST(VIEWS, { params: { path }, headers, body })));
        } catch (error) {
          // The answer to an earlier sending may have been lost: then the view is there already, as it was sent.
          if (!again || problemOf(error).problem.code !== NAME_TAKEN) throw error;
          const same = (await all()).find(
            (view) =>
              view.name === body.name &&
              view.shared === body.shared &&
              Object.keys(changedBy(view.settings, {}, body.settings)).length === 0,
          );
          if (!same) throw error;
          return same;
        }
      },
      change: async (id: string, body: ViewPatch) => {
        same();
        return viewOf(await unwrap(products.PATCH(ONE_VIEW, { params: { path: { view_id: id } }, headers, body })));
      },
      remove: async (id: string) => {
        same();
        try {
          await unwrap(products.DELETE(ONE_VIEW, { params: { path: { view_id: id } }, headers }));
        } catch (error) {
          // Gone is gone, whoever did it.
          if (problemOf(error).problem.status !== 404) throw error;
        }
      },
    };
  }, [products, connection, planId]);

  /** What there is now. */
  const received = useCallback(
    (list: readonly SavedView[]) => {
      setRead({ phase: 'ready', list });
      setAside(null);
      setKept((now) => settled(now, list));
    },
    [setKept],
  );

  const again = useCallback(() => {
    reading.current += 1;
    const mine = reading.current;
    requests.all().then(
      (list) => {
        if (there.current && mine === reading.current) received(list);
      },
      () => {
        // Those read before still are what is known.
        if (there.current && mine === reading.current) {
          setRead((now) => (now.phase === 'ready' ? now : { phase: 'failed', list: [] }));
        }
      },
    );
  }, [requests, received]);

  // The one that is chosen was deleted, by the reader in another tab or by somebody else: the plan as it is. What was
  // changed in it isn't lost with it.
  const lost = read.phase === 'ready' && kept.view !== null && !read.list.some(({ id }) => id === kept.view);
  useEffect(() => {
    if (!lost) return;
    setMine(({ kept: { changed, widths } }) => ({ kept: { ...NOTHING, widths }, gone: changed }));
  }, [lost]);

  return useMemo(() => {
    /** At once in the list, and then read: others may have changed some too. */
    const put = (view: SavedView) => {
      setRead(({ phase, list }) => ({ phase, list: inOrder([...list.filter(({ id }) => id !== view.id), view]) }));
      setKept((now) => settled(now, [view]));
      again();
      return view;
    };
    return {
      ...read,
      kept: unread ? (aside ?? { ...NOTHING, widths }) : lost ? { ...NOTHING, widths } : kept,
      gone,
      unread,
      keep: change,
      read: again,
      add: async (body, sentBefore) => put(await requests.add(body, sentBefore)),
      change: async (id, body) => put(await requests.change(id, body)),
      remove: async (id) => {
        await requests.remove(id);
        // First no longer chosen: what the reader deletes themselves, nobody has to tell them.
        setKept((now) => (now.view === id ? { ...NOTHING, widths: now.widths } : now));
        setRead(({ phase, list }) => ({ phase, list: list.filter((view) => view.id !== id) }));
        again();
      },
    };
  }, [read, kept, widths, aside, unread, lost, gone, change, setKept, again, requests]);
}
