/**
 * "Subscribe" on Rooms: the `ics` plugin's own button and dialog, as in every toolbar, for a calendar feed of the rooms
 * the page shows and not of all that Equipment books.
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

/** `action` for a feed of `shown()`, the rooms the page shows when it's pressed. */
export function ofRooms(
  action: ActionContribution<ViewContext>,
  shown: () => RoomsFeed,
): ActionContribution<ViewContext> {
  return { ...action, run: (ctx) => action.run(inRooms(ctx, shown())) };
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
