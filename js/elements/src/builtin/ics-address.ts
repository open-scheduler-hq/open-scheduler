/** A calendar feed's address as the browser reaches it, and the address calendar apps open (M4 spec §12.7). */

/** The route that makes feeds: the answer's URL less this route is where the browser reaches the API. */
export const FEEDS = '/v1/plugins/ics/feeds';

/**
 * The feed's address where this browser reaches the API: the answer's own URL less `route`, then `path`. The
 * server's `url` is the request as the server saw it, which a proxy can turn into an inner address (`http`, a private
 * host); the browser's is one the user knows works. Without the answer's URL (a fetch double), `url`.
 */
export function feedAddress(
  response: Response,
  feed: { readonly url: string; readonly path: string },
  route: string = FEEDS,
): string {
  return response.url.endsWith(route) ? response.url.slice(0, -route.length) + feed.path : feed.url;
}

/**
 * The address for calendar apps: `webcals:` for `https`, so no app fetches the secret over plain `http`; `webcal:`
 * for `http`; none for another scheme.
 */
export function appLink(address: string): string | undefined {
  const scheme = /^(https?):/i.exec(address)?.[1]?.toLowerCase();
  if (scheme === 'https') return `webcals:${address.slice('https:'.length)}`;
  if (scheme === 'http') return `webcal:${address.slice('http:'.length)}`;
  return undefined;
}
