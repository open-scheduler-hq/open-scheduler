import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/api/client';
import { ProblemError } from '../src/api/problem';
import { principalKey, principalSource } from '../src/principals';
import { fakeFetch, jsonResponse } from './fixtures';

const named = (key: string) => {
  const [kind, id] = key.split(':') as ['user' | 'group', string];
  return { kind, id, name: id.toUpperCase(), known: true };
};

describe('principalKey', () => {
  it('keys a principal as kind:id, and nothing else', () => {
    expect(principalKey({ kind: 'user', id: 'u1' })).toBe('user:u1');
    expect(principalKey({ kind: 'group', id: 'g1' })).toBe('group:g1');
    expect(principalKey({ kind: 'team', id: 'x' })).toBeNull();
    expect(principalKey('user:u1')).toBeNull();
    expect(principalKey({ kind: 'user' })).toBeNull();
  });
});

describe('principalSource', () => {
  it('searches with the query and the kinds', async () => {
    const server = fakeFetch(() => jsonResponse([named('user:al')]));
    const source = principalSource(createApiClient({ baseUrl: 'https://example.test/', fetch: server.fetch }));
    expect(await source.search('al', ['user'])).toEqual([named('user:al')]);
    const url = new URL(server.requests[0]?.url ?? '');
    expect([url.pathname, url.searchParams.get('query'), url.searchParams.getAll('kind')]).toEqual([
      '/v1/principals',
      'al',
      ['user'],
    ]);
  });

  it('names keys in chunks of 50, in order', async () => {
    const server = fakeFetch((request) => {
      const keys = new URL(request.url).searchParams.getAll('principal');
      return jsonResponse(keys.map(named));
    });
    const source = principalSource(createApiClient({ baseUrl: 'https://example.test/', fetch: server.fetch }));
    const keys = Array.from({ length: 120 }, (_, i) => `user:u${i}`);
    const answer = await source.name(keys);
    expect(answer.map((p) => p.id)).toEqual(keys.map((k) => k.slice(5)));
    expect(server.requests.map((r) => new URL(r.url).searchParams.getAll('principal').length)).toEqual([50, 50, 20]);
    expect(await source.name([])).toEqual([]);
    expect(server.requests).toHaveLength(3);
  });

  it('rejects with the problem, principals.unsupported on a 501', async () => {
    const problem = { status: 501, title: 'Not Implemented', code: 'principals.unsupported', detail: '', params: {} };
    const server = fakeFetch(() => jsonResponse(problem, 501));
    const source = principalSource(createApiClient({ baseUrl: 'https://example.test/', fetch: server.fetch }));
    const error = await source.search('al', ['user', 'group']).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).problem.code).toBe('principals.unsupported');
  });
});
