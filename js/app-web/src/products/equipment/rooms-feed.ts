/**
 * "Subscribe" on Rooms: the `ics` plugin's own button and dialog, as in every toolbar, for a calendar feed of the rooms
 * the page shows and not of all that Equipment books. It stands beside the page's title: alone in a toolbar, it would
 * take a line from the plan. The calendar feeds' settings make the same feed of every room.
 */
import type { ActionContribution, ViewContext } from '@open-scheduler/core';
import { feedsThrough, runSubscribe } from '../parts/feed-action';

export interface RoomsFeed {
  /** The name its dialog starts with. */
  readonly name: string;
  /** What its dialog says the feed has. */
  readonly intro: string;
  /** The rooms' ids. */
  readonly rooms: readonly string[];
}

/** The feed of every room of `rooms`, called `name`, as the page is. */
export function roomsFeed(t: ViewContext['t'], name: string, rooms: readonly { id: string }[]): RoomsFeed {
  return { name, intro: t('app.equipment.rooms.feedRooms'), rooms: rooms.map(({ id }) => id) };
}

/** The page's own button for it. */
export interface Subscribe {
  readonly text: string;
  run(): void;
}

/**
 * `action` for a feed of `shown()`, the rooms the page shows when it's pressed. It never shows in the toolbar: whenever
 * the view asks whether it does, `offered` gets it instead, to run with what the view gave.
 */
export function subscribeTo(
  action: ActionContribution<ViewContext>,
  shown: () => RoomsFeed,
  offered: (subscribe: Subscribe) => void,
): ActionContribution<ViewContext> {
  return {
    ...action,
    visible: (ctx) => {
      offered({ text: ctx.t(action.label), run: () => void runSubscribe(action, inRooms(ctx, shown())) });
      return false;
    },
  };
}

/** `ctx` with the rooms' name in place of the workspace's, their intro, and a client that sends the rooms along. */
export function inRooms(ctx: ViewContext, feed: RoomsFeed): ViewContext {
  return {
    ...ctx,
    workspace: ctx.workspace && { ...ctx.workspace, name: feed.name },
    client: feedsThrough(ctx.client, (body, send) => send({ ...body, resource_ids: feed.rooms })),
    t: (code, params) => (code === 'ui.ics.intro' ? feed.intro : ctx.t(code, params)),
  };
}
