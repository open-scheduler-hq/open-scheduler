import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiBaseUrl, createApiClient } from '../src/api/client';
import { createTranslator } from '../src/i18n';
import { createRegistry, type Registry, type UiContext } from '../src/registry';
import { loadPluginUi } from '../src/registry/ui-modules';
import { fakeFetch, jsonResponse, problem } from './fixtures';

const DIGEST = '0123456789abcdef';

function listed(name: string, ui: string | null = `/v1/plugins/${name}/ui.js?v=${DIGEST}`) {
  return { name, version: '1.0', builtin: false, routes: false, permissions: [], field_types: [], ui };
}

function server(answer: () => Response | Promise<Response>, baseUrl = '/scheduler') {
  const fetched = fakeFetch(() => answer());
  return createApiClient({ baseUrl, fetch: fetched.fetch });
}

/** A module whose default export registers a message under the plugin's name, and records what it was given. */
function module(name: string, seen: { registry?: Registry; context?: UiContext | undefined }[] = []) {
  return {
    default: {
      name,
      register(registry: Registry, context?: UiContext) {
        seen.push({ registry, context });
        registry.add('messages', { id: `${name}.texts`, plugin: name, locale: 'en', entries: { [`${name}.a`]: 'A' } });
      },
    },
  };
}

describe('loadPluginUi', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('imports each listed module under the API base, and registers it with a context', async () => {
    vi.stubGlobal('location', { href: 'https://app.example.test/page/index.html' });
    const client = server(
      () => jsonResponse([listed('demo'), listed('lab'), listed('bare', null)]),
      'https://app.example.test/scheduler',
    );
    const registry = createRegistry();
    const imported: string[] = [];
    const seen: { registry?: Registry; context?: UiContext | undefined }[] = [];
    const translator = createTranslator('de');
    const result = await loadPluginUi({
      client,
      registry,
      locale: 'de',
      translator,
      baseUrl: '/scheduler/', // a base relative to the page, as a same-origin host gives it
      importModule: async (url) => {
        imported.push(url);
        return module(url.includes('/demo/') ? 'demo' : 'lab', seen);
      },
    });
    expect(imported).toEqual([
      `https://app.example.test/scheduler/v1/plugins/demo/ui.js?v=${DIGEST}`,
      `https://app.example.test/scheduler/v1/plugins/lab/ui.js?v=${DIGEST}`,
    ]);
    expect(result).toEqual({ listed: true, loaded: ['demo', 'lab'], failed: [] });
    expect(seen).toHaveLength(2);
    expect(seen[0]?.registry).toBe(registry);
    expect(seen[0]?.context).toEqual({ client, translator, locale: 'de' });
    expect(registry.list('messages').map((c) => c.id)).toEqual(['demo.texts', 'lab.texts']);
  });

  it('imports from the API’s own origin when it is on another one', async () => {
    const client = server(() => jsonResponse([listed('demo')]), 'https://api.example.test/scheduler/');
    expect(apiBaseUrl(client)).toBe('https://api.example.test/scheduler');
    const imported: string[] = [];
    await loadPluginUi({
      client,
      registry: createRegistry(),
      locale: 'en',
      importModule: async (url) => {
        imported.push(url);
        return module('demo');
      },
    });
    expect(imported).toEqual([`https://api.example.test/scheduler/v1/plugins/demo/ui.js?v=${DIGEST}`]);
  });

  it('takes a base URL it is given over the client’s', async () => {
    const client = server(() => jsonResponse([listed('demo')]), 'https://api.example.test/scheduler');
    const imported: string[] = [];
    await loadPluginUi({
      client,
      registry: createRegistry(),
      locale: 'en',
      baseUrl: 'https://cdn.example.test/engine/',
      importModule: async (url) => {
        imported.push(url);
        return module('demo');
      },
    });
    expect(imported).toEqual([`https://cdn.example.test/engine/v1/plugins/demo/ui.js?v=${DIGEST}`]);
  });

  it('imports nothing from an address of another form, and says so', async () => {
    const hostile = [
      listed('a', 'https://evil.example.test/x.js'),
      listed('b', '//evil.example.test/x.js'),
      listed('c', `/v1/plugins/c/../d/ui.js?v=${DIGEST}`),
      listed('e', `/v1/plugins/f/ui.js?v=${DIGEST}`),
      listed('g', '/v1/plugins/g/ui.js'),
      listed('h', `/v1/plugins/h/ui.js?v=${DIGEST}&x=1`),
    ];
    const client = server(() => jsonResponse(hostile), 'https://api.example.test');
    const importModule = vi.fn(async () => module('x'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await loadPluginUi({ client, registry: createRegistry(), locale: 'en', importModule });
    expect(importModule).not.toHaveBeenCalled();
    expect(result.loaded).toEqual([]);
    expect(result.failed.map((f) => f.plugin)).toEqual(['a', 'b', 'c', 'e', 'g', 'h']);
    for (const failure of result.failed) expect(String(failure.error)).toContain('unexpected module address');
    expect(warn).toHaveBeenCalled();
  });

  it('keeps going past a module that fails to load, has no plugin, or throws in register', async () => {
    const client = server(
      () => jsonResponse([listed('gone'), listed('empty'), listed('throws'), listed('fine')]),
      'https://api.example.test',
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await loadPluginUi({
      client,
      registry: createRegistry(),
      locale: 'en',
      importModule: async (url) => {
        if (url.includes('/gone/')) throw new TypeError('Failed to fetch dynamically imported module');
        if (url.includes('/empty/')) return { default: 42 };
        if (url.includes('/throws/'))
          return {
            default: {
              name: 'throws',
              register() {
                throw new Error('boom');
              },
            },
          };
        return module('fine');
      },
    });
    expect(result.loaded).toEqual(['fine']);
    expect(result.failed.map((f) => f.plugin)).toEqual(['gone', 'empty', 'throws']);
    expect(String(result.failed[1]?.error)).toContain('no UI plugin as its default export');
    expect(result.failed[0]?.url).toBe(`https://api.example.test/v1/plugins/gone/ui.js?v=${DIGEST}`);
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('imports a module once per registry', async () => {
    const client = server(() => jsonResponse([listed('demo')]), 'https://api.example.test');
    const registry = createRegistry();
    const importModule = vi.fn(async () => module('demo'));
    await loadPluginUi({ client, registry, locale: 'en', importModule });
    const again = await loadPluginUi({ client, registry, locale: 'de', importModule });
    expect(importModule).toHaveBeenCalledTimes(1);
    expect(again).toEqual({ listed: true, loaded: [], failed: [] });
    await loadPluginUi({ client, registry: createRegistry(), locale: 'en', importModule });
    expect(importModule).toHaveBeenCalledTimes(2);
  });

  it('tries a module again after it failed to load', async () => {
    const client = server(() => jsonResponse([listed('demo')]), 'https://api.example.test');
    const registry = createRegistry();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let attempts = 0;
    const importModule = async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('offline');
      return module('demo');
    };
    expect((await loadPluginUi({ client, registry, locale: 'en', importModule })).failed).toHaveLength(1);
    expect((await loadPluginUi({ client, registry, locale: 'en', importModule })).loaded).toEqual(['demo']);
  });

  it('says the plugins weren’t listed when GET /v1/plugins fails, and loads them on a later call', async () => {
    let answer: () => Response = () => jsonResponse(problem(401, 'unauthenticated'), 401);
    const client = server(() => answer(), 'https://api.example.test');
    const registry = createRegistry();
    const importModule = vi.fn(async () => module('demo'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await loadPluginUi({ client, registry, locale: 'en', importModule })).toEqual({
      listed: false,
      loaded: [],
      failed: [],
    });
    answer = () => {
      throw new TypeError('network down');
    };
    expect((await loadPluginUi({ client, registry, locale: 'en', importModule })).listed).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
    answer = () => jsonResponse([listed('demo')]);
    expect(await loadPluginUi({ client, registry, locale: 'en', importModule })).toEqual({
      listed: true,
      loaded: ['demo'],
      failed: [],
    });
  });

  it('treats a server without GET /v1/plugins as one without modules', async () => {
    const client = server(() => jsonResponse(problem(404, 'not_found'), 404), 'https://api.example.test');
    expect(await loadPluginUi({ client, registry: createRegistry(), locale: 'en' })).toEqual({
      listed: true,
      loaded: [],
      failed: [],
    });
  });
});

describe('the built import', () => {
  it('keeps the comments that tell bundlers to leave the import alone', async () => {
    const { build } = await import('vite');
    const output = await build({
      root: new URL('..', import.meta.url).pathname,
      logLevel: 'silent',
      build: { write: false },
    });
    const chunks = (Array.isArray(output) ? output : [output]).flatMap((o) => ('output' in o ? o.output : []));
    const code = chunks.map((chunk) => ('code' in chunk ? chunk.code : '')).join('\n');
    expect(code).toMatch(/import\(\s*\/\*\s*@vite-ignore\s*\*\/\s*\/\*\s*webpackIgnore:\s*true\s*\*\//);
  }, 60_000);
});
