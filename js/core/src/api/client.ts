/** A typed client for the REST API: `openapi-fetch` over the generated `paths`, no generated classes (spec §6.2). */
import createClient, { type Client } from 'openapi-fetch';
import type { paths } from './schema';

export type ApiClient = Client<paths>;

export interface ApiClientOptions {
  /** Where the host mounted the API, e.g. `/scheduler` or `https://api.example.com/scheduler`. */
  baseUrl: string;
  /**
   * Extra headers for every request, e.g. `{ Authorization: 'Bearer …' }` for hosts that use tokens. Tokens go only
   * through here: never in URLs or `localStorage` (CLAUDE.md §4.9).
   */
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  /** `same-origin` (default) sends the host's cookies to the same origin; `include` also to another origin. */
  credentials?: RequestCredentials;
  /** A `fetch` to use instead of the global one (tests, server-side rendering). */
  fetch?: typeof globalThis.fetch;
}

/** The clients made with `getHeaders`: their next request may carry new headers, such as a fresh token. */
const refreshing = new WeakSet<ApiClient>();
/** Each client's base URL, as `createApiClient` was given it, without trailing slashes. */
const bases = new WeakMap<ApiClient, string>();

/**
 * Where the API of a client made by `createApiClient` is mounted, without trailing slashes (`/scheduler`,
 * `https://api.example.com/scheduler`); undefined for another client. Plugins' UI modules are served under it.
 */
export function apiBaseUrl(client: ApiClient): string | undefined {
  return bases.get(client);
}

/** Whether `client` was made with `getHeaders`, so a request it repeats may pass where the last one was refused. */
export function refreshesHeaders(client: ApiClient): boolean {
  return refreshing.has(client);
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const client = createClient<paths>({
    baseUrl,
    credentials: options.credentials ?? 'same-origin',
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const { getHeaders } = options;
  if (getHeaders) {
    client.use({
      async onRequest({ request }) {
        for (const [name, value] of Object.entries(await getHeaders())) request.headers.set(name, value);
        return request;
      },
    });
    refreshing.add(client);
  }
  bases.set(client, baseUrl);
  return client;
}
