/**
 * The `ics` plugin's "Subscribe" where a page of the app has it as a button of its own (Rooms, the calendar feeds'
 * settings): the action as its plugin, or a host's under the same id, has it in a toolbar, and the requests it makes a
 * feed with, for a page to add to them or to learn of the feed made.
 */
import type { ActionContribution, ApiClient, ViewContext } from '@open-scheduler/core';

/** The action's id in the registry. */
export const SUBSCRIBE = 'ics.subscribe';

/** Where it makes the feed. */
const FEEDS = '/v1/plugins/ics/feeds';

interface Init {
  body?: object;
}
/** The answer to it: `data` is the feed, when it was made. */
export interface FeedAnswer {
  data?: { id: string; name: string };
}
type Post = (path: string, init: Init) => Promise<FeedAnswer>;

/** `client` with `through` between the action and the server where it makes a feed; all else goes as it is. */
export function feedsThrough(
  client: ApiClient,
  through: (body: object, send: (body: object) => Promise<FeedAnswer>) => Promise<FeedAnswer>,
): ApiClient {
  const post = client.POST as unknown as Post;
  const POST: Post = (path, init) =>
    path === FEEDS ? through(init.body ?? {}, (body) => post(path, { ...init, body })) : post(path, init);
  return { ...client, POST: POST as unknown as ApiClient['POST'] };
}

/** Runs `action`; one that fails is told, as a view's toolbar does. */
export async function runSubscribe(action: ActionContribution<ViewContext>, ctx: ViewContext): Promise<void> {
  try {
    await action.run(ctx);
  } catch (error) {
    console.error(error);
    ctx.toast(ctx.t('unknown'), 'error');
  }
}
