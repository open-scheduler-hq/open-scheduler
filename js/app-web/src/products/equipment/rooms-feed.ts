/**
 * "Subscribe" on Rooms: the `ics` plugin's own button and dialog, as in every toolbar, for a calendar feed of the rooms
 * the page shows and not of all that Equipment books. It stands beside the page's title: alone in a toolbar, it would
 * take a line from the plan.
 */
import type { ActionContribution, ApiClient, ViewContext } from '@open-scheduler/core';

/** The one of the plugins' toolbar buttons that Rooms shows. */
export const SUBSCRIBE = 'ics.subscribe';

/** Where the button makes the feed. */
const FEEDS = '/v1/plugins/ics/feeds';

export interface RoomsFeed {
  /** The name its dialog starts with. */
  readonly name: string;
  /** What its dialog says the feed has. */
  readonly intro: string;
  /** The rooms' ids. */
  readonly rooms: readonly string[];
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
  const run = async (ctx: ViewContext) => {
    try {
      await action.run(inRooms(ctx, shown()));
    } catch (error) {
      console.error(error);
      ctx.toast(ctx.t('unknown'), 'error');
    }
  };
  return {
    ...action,
    visible: (ctx) => {
      offered({ text: ctx.t(action.label), run: () => void run(ctx) });
      return false;
    },
  };
}

/** `ctx` with the rooms' name in place of the workspace's, their intro, and a client that sends the rooms along. */
function inRooms(ctx: ViewContext, feed: RoomsFeed): ViewContext {
  const post = ctx.client.POST as (path: string, init: { body?: object }) => Promise<unknown>;
  const withRooms = (path: string, init: { body?: object }) =>
    post(path, path === FEEDS ? { ...init, body: { ...init.body, resource_ids: feed.rooms } } : init);
  return {
    ...ctx,
    workspace: ctx.workspace && { ...ctx.workspace, name: feed.name },
    client: { ...ctx.client, POST: withRooms as ApiClient['POST'] },
    t: (code, params) => (code === 'ui.ics.intro' ? feed.intro : ctx.t(code, params)),
  };
}
