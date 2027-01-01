/**
 * The API clients: the app's (`openapi-fetch` over its generated `paths`, at
 * `/api/app`), the library's (core's `createApiClient`, at `/api`) and its plugins' (AI, products: People and
 * Locations), each typed from its own document. They send through one `fetch` that adds the
 * connection's headers, tells the connection about every refused answer, and sends a request again when it says so.
 * Only `visitors` doesn't: somebody without an account asks there, so it says nothing of who is signed in, and no
 * answer there ends a session.
 */
import { type ApiClient, createApiClient, isProblem, type Problem } from '@open-scheduler/core';
import createClient, { type Client } from 'openapi-fetch';
import type { paths as AiPaths } from './ai-schema';
import type { paths } from './app-schema';
import { type Connection, CSRF_HEADER, ORGANIZATION_HEADER } from './connection';
import type { paths as ProductsPaths } from './products-schema';

export type AppClient = Client<paths>;
/** The AI plugin's routes (`/api/v1/plugins/ai/…`), typed from its own OpenAPI document. */
export type AiClient = Client<AiPaths>;
/** The products plugin's routes (`/api/v1/plugins/products/…`: People, Locations), typed from its own document. */
export type ProductsClient = Client<ProductsPaths>;

export interface Clients {
  app: AppClient;
  library: ApiClient;
  ai: AiClient;
  products: ProductsClient;
  /** The products plugin's public routes (`…/products/visitors/…`), with no cookie and no header of the session. */
  visitors: ProductsClient;
  /**
   * The library in one of the person's organizations, whichever the page is in: to look for something in each. What it
   * refuses is the caller's to show.
   */
  libraryIn(organization: string): ApiClient;
}

/** The answers the connection acted on (the session ended, …): a page shows nothing for them. */
const handled = new WeakSet<Response>();

export function isHandled(response: Response): boolean {
  return handled.has(response);
}

async function problemOf(response: Response): Promise<Problem | null> {
  try {
    const body: unknown = await response.clone().json();
    return isProblem(body) ? { ...body, params: body.params ?? {} } : null;
  } catch {
    return null;
  }
}

/** A `fetch` that goes through `connection`. A request that names its organization itself stays in that one. */
export function connectedFetch(connection: Connection, fetchImpl: typeof fetch = globalThis.fetch): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    const copy = request.clone(); // the body, for sending it again
    const named = request.headers.has(ORGANIZATION_HEADER);
    const addTo = (headers: Headers) => {
      for (const [name, value] of Object.entries(connection.headers(path))) {
        if (!named || name !== ORGANIZATION_HEADER) headers.set(name, value);
      }
    };
    addTo(request.headers);
    const response = await fetchImpl(request);
    if (response.ok) return response;
    const answer = await connection.answered(response.status, await problemOf(response));
    if (answer === 'handled') handled.add(response);
    if (answer !== 'retry') return response;
    addTo(copy.headers);
    if (connection.csrfToken === null) copy.headers.delete(CSRF_HEADER);
    const again = await fetchImpl(copy);
    if (!again.ok && (await connection.answered(again.status, await problemOf(again), true)) === 'handled') {
      handled.add(again);
    }
    return again;
  };
}

/** Both clients over `connection`; `fetchImpl`: the `fetch` to send with (tests). */
export function createClients(connection: Connection, fetchImpl?: typeof fetch): Clients {
  const send = connectedFetch(connection, fetchImpl);
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return {
    app: createClient<paths>({ baseUrl: `${origin}/api/app`, credentials: 'same-origin', fetch: send }),
    library: createApiClient({ baseUrl: `${origin}/api`, getHeaders: () => connection.headers(), fetch: send }),
    ai: createClient<AiPaths>({ baseUrl: `${origin}/api`, credentials: 'same-origin', fetch: send }),
    products: createClient<ProductsPaths>({ baseUrl: `${origin}/api`, credentials: 'same-origin', fetch: send }),
    visitors: createClient<ProductsPaths>({
      baseUrl: `${origin}/api`,
      credentials: 'omit',
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    }),
    libraryIn: (organization) =>
      createApiClient({
        baseUrl: `${origin}/api`,
        getHeaders: () => ({ ...connection.headers(), [ORGANIZATION_HEADER]: organization }),
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      }),
  };
}
