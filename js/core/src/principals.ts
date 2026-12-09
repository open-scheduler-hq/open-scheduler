/**
 * Users and groups for `principals` fields (M8 spec §2.1): a key for each (`user:<id>`, `group:<id>`) and a source
 * that finds and names them through `GET /v1/principals`. A host whose hooks can't find people answers 501, which
 * rejects with `principals.unsupported`, so an editor can fall back to showing ids.
 */
import type { ApiClient } from './api/client';
import { networkProblem, ProblemError, problemFromResponse } from './api/problem';
import type { Schemas } from './api/types';

export type NamedPrincipal = Schemas['NamedPrincipalOut'];
export type PrincipalKind = 'user' | 'group';

/** The most keys one naming request takes (the server's limit). */
export const NAMED_PER_REQUEST = 50;

export interface PrincipalSource {
  /** Users and groups whose name or id matches `query` (at least two characters). */
  search(query: string, kinds: readonly PrincipalKind[]): Promise<NamedPrincipal[]>;
  /** The names of these `kind:id` keys, in order; one the host doesn't know comes back with its id as name. */
  name(keys: readonly string[]): Promise<NamedPrincipal[]>;
}

/** A `principals` entry's key, `kind:id`; null for anything that isn't one. */
export function principalKey(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const { kind, id } = value as Record<string, unknown>;
  if ((kind !== 'user' && kind !== 'group') || typeof id !== 'string' || id === '') return null;
  return `${kind}:${id}`;
}

async function read(
  client: ApiClient,
  query: { query?: string; kind?: PrincipalKind[]; principal?: string[] },
): Promise<NamedPrincipal[]> {
  const ask = () => client.GET('/v1/principals', { params: { query } });
  let answer: Awaited<ReturnType<typeof ask>>;
  try {
    answer = await ask();
  } catch (error) {
    throw new ProblemError(networkProblem(error));
  }
  if (!answer.data) throw new ProblemError(problemFromResponse(answer.response, answer.error));
  return answer.data;
}

/** A `PrincipalSource` over the API; names go in chunks of `NAMED_PER_REQUEST`. */
export function principalSource(client: ApiClient): PrincipalSource {
  return {
    search: (query, kinds) => read(client, { query, kind: [...kinds] }),
    async name(keys) {
      const found: NamedPrincipal[] = [];
      for (let start = 0; start < keys.length; start += NAMED_PER_REQUEST) {
        found.push(...(await read(client, { principal: keys.slice(start, start + NAMED_PER_REQUEST) })));
      }
      return found;
    },
  };
}
