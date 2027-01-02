/**
 * A plan for a page (M12 spec §4.7): its store (plan-store.ts), fed by the workspace's live stream while the tab shows,
 * and asked every 30 seconds while there is none. Each new stream tells nothing of before it, so the plan is read whole
 * with its first connection, or after half a second without one. Leaving the page closes the store, which still sends
 * what waits. Its saved views are read at the same times (`readViews`), and alone when only they changed.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { follow } from '../../reads/live';
import { useClients } from '../../session/session';
import { PLAN_CHANGED, planApi } from './data';
import { createPlanStore, type PlanState, type PlanStore } from './plan-store';

/** How long the first read waits for the stream: what is read once it's there misses nothing. */
const STREAM_WAIT = 500;
/** How often the plan is asked for while no stream tells of changes. */
const ASK_EVERY = 30_000;

const LOADING: PlanState = {
  phase: 'loading',
  problem: null,
  plan: null,
  tasks: [],
  links: [],
  byId: new Map(),
  periods: [],
  revision: 0,
  canUndo: false,
  canRedo: false,
  ownLast: false,
  saving: false,
  offline: false,
};

const nothing = () => () => undefined;

/** `store` is null only before the first effect; `workspace`: the product's, whose stream tells of its plans. */
export function usePlan(
  workspace: string,
  planId: string,
  readViews: () => void = () => undefined,
): { store: PlanStore | null; state: PlanState } {
  const { library, products, connection } = useClients();
  const [store, setStore] = useState<PlanStore | null>(null);
  const views = useRef(readViews);
  views.current = readViews;

  useEffect(() => {
    const { person } = connection;
    const same = () => (connection.person === null ? null : connection.person === person);
    const made = createPlanStore(planApi(products, planId, connection.organization()), same);
    setStore(made);
    const load = () => {
      made.load();
      views.current();
    };
    const check = () => {
      made.check();
      views.current();
    };
    let stop: (() => void) | null = null;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    let asking: ReturnType<typeof setInterval> | undefined;
    const ask = (on: boolean) => {
      if (on) asking ??= setInterval(check, ASK_EVERY);
      else {
        clearInterval(asking);
        asking = undefined;
      }
    };
    const start = () => {
      ask(true);
      waiting = setTimeout(load, STREAM_WAIT);
      stop = follow(library, workspace, {
        // After a lost place; the new stream's first connection loads the plan.
        changed: () => undefined,
        onPlugin: (op) => {
          if (op.type !== PLAN_CHANGED || op.subject_id !== planId) return;
          if (op.data.views === true) views.current();
          else made.heard(op.data);
        },
        status: (online, fresh) => {
          ask(!online);
          if (!fresh) return;
          clearTimeout(waiting);
          load();
        },
        // Whether the plan is still the reader's, the plan itself says.
        end: () => {
          ask(true);
          load();
        },
      });
    };
    const end = () => {
      stop?.();
      stop = null;
      clearTimeout(waiting);
      ask(false);
    };
    const visibility = () => {
      if (document.visibilityState === 'hidden') end();
      else if (!stop) start();
    };
    const online = () => made.retry();
    const leaving = (event: BeforeUnloadEvent) => {
      if (made.state.saving) event.preventDefault();
    };
    // A tab opened in the background is read once all the same.
    if (document.visibilityState === 'hidden') waiting = setTimeout(load, STREAM_WAIT);
    else start();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('online', online);
    window.addEventListener('beforeunload', leaving);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      end();
      // What waits is still sent, as the page said: until then the tab asks before it closes.
      void made.close().then(() => {
        window.removeEventListener('online', online);
        window.removeEventListener('beforeunload', leaving);
      });
    };
  }, [library, products, connection, workspace, planId]);

  const state = useSyncExternalStore(store?.subscribe ?? nothing, () => store?.state ?? LOADING);
  return { store, state };
}
