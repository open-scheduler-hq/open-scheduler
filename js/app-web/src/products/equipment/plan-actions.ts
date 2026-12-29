/**
 * "Export CSV" and "Subscribe" on Equipment's pages with a plan (M10 spec §6.3), Rooms and All bookings: the `csv` and
 * `ics` plugins' own buttons, as in every toolbar, for the items the page shows and not for all that Equipment books.
 * They stand beside the page's title: in a toolbar of their own they would take a line from the plan. The calendar
 * feeds' settings make the same feeds (settings/feeds.tsx).
 *
 * - The file has the bookings of those items in the period the page's bar names.
 * - The feed has theirs from now on, or all of Equipment's, of items added later too.
 */
import type { ActionContribution, Registry, ViewContext } from '@open-scheduler/core';
import { useMemo, useRef, useState } from 'react';
import { EXPORT, exportOnly } from '../parts/export-action';
import { feedsThrough, SUBSCRIBE } from '../parts/feed-action';
import { runAction } from '../parts/run-action';
import type { PlanNames } from './plan-names';
import { equipmentRegistry } from './words';

export interface PlanFeed {
  /** The name its dialog starts with. */
  readonly name: string;
  /** What its dialog says the feed has. */
  readonly intro: string;
  /** The items' ids; null for all that Equipment books. */
  readonly items: readonly string[] | null;
  /** It starts with everyone's bookings, not with the person's own. */
  readonly everyones?: boolean;
  /** Why there can be no such feed: its dialog says this instead. */
  readonly impossible?: string;
}

/** The most items a feed can name (the server's limit). */
export const MOST_ITEMS = 1000;

/** One of the page's own buttons (plan-buttons.tsx). */
export interface PlanButton {
  readonly id: string;
  readonly text: string;
  run(): void;
}

/** What the page shows. */
export interface PlanShown {
  readonly feed: PlanFeed;
  /** The items' ids, for the file. */
  readonly items: readonly string[];
  /** The period the bar names. */
  readonly range: { start: Date; end: Date };
}

/** The feed of every room of `rooms`, called `name`, as the page is. */
export function roomsFeed(t: ViewContext['t'], name: string, rooms: readonly { id: string }[]): PlanFeed {
  return { name, intro: t('app.equipment.rooms.feedRooms'), items: rooms.map(({ id }) => id) };
}

/** The feed of all that Equipment books, called `name`, as All bookings is. */
export function itemsFeed(t: ViewContext['t'], name: string): PlanFeed {
  return { name, intro: t('app.equipment.all.feed'), items: null, everyones: true };
}

/** `ctx` with the feed's name for the workspace's, its intro and first choice, and a client that sends its items along. */
export function forFeed(ctx: ViewContext, feed: PlanFeed): ViewContext {
  const { items } = feed;
  return {
    ...ctx,
    workspace: ctx.workspace && { ...ctx.workspace, name: feed.name },
    ...(feed.everyones ? { feed: { mine: false } } : {}),
    client: items ? feedsThrough(ctx.client, (body, send) => send({ ...body, resource_ids: items })) : ctx.client,
    t: (code, params) => (code === 'ui.ics.intro' ? feed.intro : ctx.t(code, params)),
  };
}

type Action = ActionContribution<ViewContext>;

/** "Subscribe", for a feed there can't be: why, in the dialog that would make it. */
const sayImpossible = (action: Action, why: string): Action => ({
  ...action,
  run: async (ctx) => {
    const close = { id: 'close', text: ctx.t('ui.close'), primary: true };
    await ctx.dialog({ title: ctx.t('ui.ics.title'), body: [why], actions: [close] });
  },
});

/** The buttons the page has of its own, in their order, and how each runs. */
const OWN: ReadonlyMap<string, (action: Action, ctx: ViewContext, shown: PlanShown) => Promise<void>> = new Map([
  [
    EXPORT,
    (action, ctx, { items, range }) => runAction(action, { ...ctx, range, client: exportOnly(ctx.client, items) }),
  ],
  [
    SUBSCRIBE,
    (action, ctx, { feed }) =>
      feed.impossible ? runAction(sayImpossible(action, feed.impossible), ctx) : runAction(action, forFeed(ctx, feed)),
  ],
]);

/** One of them, once the view can run it. */
interface Offer {
  readonly text: string;
  run(): void;
}

/**
 * `action` for what the page shows when it's pressed. It never shows in the toolbar: whenever the view asks whether it
 * does, `offered` gets it instead, to run with what the view gave; null where it wouldn't show.
 */
function besideTitle(
  action: ActionContribution<ViewContext>,
  shown: () => PlanShown,
  offered: (id: string, offer: Offer | null) => void,
): ActionContribution<ViewContext> {
  const { id } = action;
  return {
    ...action,
    visible: (ctx) => {
      const shows = action.visible === undefined || action.visible(ctx);
      const run = () => void (OWN.get(id)?.(action, ctx, shown()) ?? runAction(action, ctx));
      offered(id, shows ? { text: ctx.t(action.label), run } : null);
      return false;
    },
  };
}

/** `base` with Equipment's words and those of `names`, and of the toolbar's buttons only `OWN`, elsewhere. */
function planRegistry(
  base: Registry,
  names: PlanNames,
  shown: () => PlanShown,
  offered: (id: string, offer: Offer | null) => void,
): Registry {
  const words = equipmentRegistry(base);
  return {
    ...words,
    list(point, active) {
      const listed = words.list(point, active);
      if (point === 'toolbarActions') {
        const buttons = words.list('toolbarActions', active).filter(({ id }) => OWN.has(id));
        return buttons.map((button) => besideTitle(button, shown, offered)) as unknown as typeof listed;
      }
      if (point === 'messages' && names.empty !== undefined) {
        const said = { plugin: 'app', entries: { 'ui.timeline.empty': names.empty } }; // in the person's language
        const texts = (['en', 'de'] as const).map((locale) => ({
          ...said,
          id: `app.equipment.plan.${locale}`,
          locale,
        }));
        return [...listed, ...(texts as unknown as typeof listed)];
      }
      const own = { barName: names.bar, tooltipLines: names.tooltip, resourceNote: names.note };
      const first = own[point as keyof typeof own];
      return first ? ([first, ...listed] as unknown as typeof listed) : listed;
    },
  };
}

/**
 * The registry for the page's calendar or timeline, the same one while `base` and `names` are, so it doesn't start
 * over with each render; and the page's own buttons, as `view`, the element that shows, last could run them.
 */
export function usePlanActions(base: Registry, names: PlanNames, view: string, shown: PlanShown) {
  // Read when a button is pressed: another room or another week changes no registry.
  const now = useRef({ view, shown });
  now.current = { view, shown };
  const offers = useRef(new Map<string, Offer>());
  const [texts, setTexts] = useState<{ of: string; by: Readonly<Record<string, string>> }>({ of: view, by: {} });
  const registry = useMemo(
    () =>
      planRegistry(
        base,
        names,
        () => now.current.shown,
        (id, offer) => {
          if (offer) offers.current.set(id, offer);
          const of = now.current.view;
          setTexts((last) => {
            const by = last.of === of ? last.by : {};
            if (last.of === of && by[id] === offer?.text) return last;
            const { [id]: _, ...others } = by;
            return { of, by: offer ? { ...others, [id]: offer.text } : others };
          });
        },
      ),
    [base, names],
  );
  const by = texts.of === view ? texts.by : {};
  const buttons = [...OWN.keys()].flatMap((id): PlanButton[] => {
    const text = by[id];
    return text === undefined ? [] : [{ id, text, run: () => offers.current.get(id)?.run() }];
  });
  return { registry, buttons };
}
