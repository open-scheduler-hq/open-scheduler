import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../src/api/client';
import { loadServerPlugins, NO_SERVER_PLUGINS, pluginMessages, type ServerPlugins } from '../src/api/plugins';
import { createTranslator } from '../src/i18n';
import { createRegistry } from '../src/registry';
import { fakeFetch, jsonResponse, problem } from './fixtures';

function plugin(name: string, messages: Record<string, string> = {}) {
  return {
    name,
    version: '1.0',
    builtin: false,
    routes: false,
    permissions: [],
    field_types: [],
    rule_kinds: [],
    messages,
  };
}

function serve(handler: (request: Request) => Response | Promise<Response>) {
  const server = fakeFetch(handler);
  return {
    client: createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch }),
    requests: server.requests,
  };
}

/** The server's plugins, from a request that must succeed. */
async function plugins(client: ReturnType<typeof serve>['client'], locale: 'en' | 'de'): Promise<ServerPlugins> {
  const answer = await loadServerPlugins(client, locale);
  if (answer === null) throw new Error('the request failed');
  return answer;
}

describe('loadServerPlugins', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the server’s plugins and their texts in a locale', async () => {
    const { client, requests } = serve(() =>
      jsonResponse([plugin('demo', { 'demo.a': 'A' }), plugin('lab', { 'lab.b': 'B' })]),
    );
    const read = await plugins(client, 'de');
    expect([...read.names]).toEqual(['demo', 'lab']);
    expect(read.messages).toEqual({ 'demo.a': 'A', 'lab.b': 'B' });
    const url = new URL(requests[0]?.url ?? '');
    expect(url.pathname).toBe('/scheduler/v1/plugins');
    expect(url.searchParams.get('locale')).toBe('de');
  });

  it('knows the field types the active plugins bring', async () => {
    const { client } = serve(() =>
      jsonResponse([
        { ...plugin('demo'), field_types: ['demo.ticket'] },
        { ...plugin('lab'), field_types: [7, 'lab.x'] },
      ]),
    );
    expect([...(await plugins(client, 'en')).fieldTypes]).toEqual(['demo.ticket', 'lab.x']);
    expect([...NO_SERVER_PLUGINS.fieldTypes]).toEqual([]);
  });

  it('takes a server without the route (404) as one without plugins, quietly', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client } = serve(() => jsonResponse(problem(404, 'not_found'), 404));
    expect(await loadServerPlugins(client, 'en')).toBe(NO_SERVER_PLUGINS);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['an error', () => jsonResponse(problem(500, 'internal'), 500)],
    [
      'a request that fails',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
    ['an answer that isn’t a list', () => jsonResponse({ plugins: [] })],
  ])('answers null for %s, so the caller keeps what it had, and warns', async (_, handler) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client } = serve(handler);
    expect(await loadServerPlugins(client, 'en')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('skips entries that aren’t plugins, and texts that aren’t text', async () => {
    const { client } = serve(() =>
      jsonResponse([null, { name: 7 }, { ...plugin('demo'), messages: { 'demo.a': 'A', 'demo.b': 3 } }]),
    );
    const read = await plugins(client, 'en');
    expect([...read.names]).toEqual(['demo']);
    expect(read.messages).toEqual({ 'demo.a': 'A' });
  });
});

describe('pluginMessages', () => {
  const SERVER_DE: ServerPlugins = {
    names: new Set(['demo']),
    fieldTypes: new Set(),
    messages: { 'demo.b': 'B (server, de)' },
  };
  const SERVER_EN: ServerPlugins = {
    names: new Set(['demo']),
    fieldTypes: new Set(),
    messages: { 'demo.b': 'B (server, en)' },
  };

  function registry() {
    const r = createRegistry();
    r.add('messages', { id: 'en', plugin: 'ui', locale: 'en', entries: { 'ui-x.a': 'A', 'demo.b': 'B (host)' } });
    r.add('messages', { id: 'de', plugin: 'ui', locale: 'de', entries: { 'ui-x.a': 'A (de)' } });
    r.add('messages', { id: 'gone', plugin: 'ui', locale: 'de', requires: 'gone', entries: { 'ui-x.a': 'never' } });
    return r;
  }

  it('layers the registry’s English texts, the server’s, then the registry’s in the locale', () => {
    expect(pluginMessages(registry(), SERVER_DE, 'de')).toEqual([
      { 'ui-x.a': 'A', 'demo.b': 'B (host)' },
      { 'demo.b': 'B (server, de)' },
      { 'ui-x.a': 'A (de)' },
    ]);
  });

  it('lets a host reword a server plugin’s text in its language, and else shows the server’s', () => {
    const r = registry();
    const de = createTranslator('de', { messages: pluginMessages(r, SERVER_DE, 'de') });
    const en = createTranslator('en', { messages: pluginMessages(r, SERVER_EN, 'en') });
    expect([de.t('demo.b'), de.t('ui-x.a')]).toEqual(['B (server, de)', 'A (de)']);
    expect([en.t('demo.b'), en.t('ui-x.a')]).toEqual(['B (host)', 'A']);
  });

  it('keeps the locale’s own text of a core key over the registry’s English rewording of it', () => {
    const r = createRegistry();
    const entries = { 'ui.busy': 'Occupied', 'ui-x.only': 'Only in English' };
    r.add('messages', { id: 'en', plugin: 'ui', locale: 'en', entries });
    const de = createTranslator('de', { messages: pluginMessages(r, NO_SERVER_PLUGINS, 'de') });
    expect(de.t('ui.busy')).toBe('Belegt'); // the built-in German text
    expect(de.t('ui-x.only')).toBe('Only in English'); // English stands in for a text the locale lacks
    const en = createTranslator('en', { messages: pluginMessages(r, NO_SERVER_PLUGINS, 'en') });
    expect(en.t('ui.busy')).toBe('Occupied');
    r.add('messages', { id: 'de', plugin: 'ui', locale: 'de', entries: { 'ui.busy': 'Besetzt' } });
    const reworded = createTranslator('de', { messages: pluginMessages(r, NO_SERVER_PLUGINS, 'de') });
    expect(reworded.t('ui.busy')).toBe('Besetzt'); // a rewording in the locale wins
  });

  it('reads a contribution’s locale by its language', () => {
    const r = createRegistry();
    r.add('messages', { id: 'at', plugin: 'ui', locale: 'de-AT', entries: { 'ui-x.c': 'C' } });
    r.add('messages', { id: 'upper', plugin: 'ui', locale: 'DE', entries: { 'ui-x.d': 'D' } });
    r.add('messages', { id: 'fr', plugin: 'ui', locale: 'fr', entries: { 'ui-x.e': 'E' } });
    expect(pluginMessages(r, NO_SERVER_PLUGINS, 'de')).toEqual([{}, {}, { 'ui-x.c': 'C', 'ui-x.d': 'D' }]);
  });

  it('skips a contribution whose texts aren’t an object, and logs it once', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = createRegistry();
    r.add('messages', { id: 'bad', plugin: 'ui', locale: 'en', entries: null as unknown as Record<string, string> });
    r.add('messages', { id: 'odd', plugin: 'ui', locale: 7 as unknown as string, entries: {} });
    r.add('messages', { id: 'good', plugin: 'ui', locale: 'en', entries: { 'ui-x.a': 'A' } });
    expect(pluginMessages(r, NO_SERVER_PLUGINS, 'en')[0]).toEqual({ 'ui-x.a': 'A' });
    pluginMessages(r, NO_SERVER_PLUGINS, 'en');
    expect(error).toHaveBeenCalledTimes(2);
  });
});
