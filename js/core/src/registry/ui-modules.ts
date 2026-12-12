/**
 * Loading the UI modules the server's plugins ship (M7 spec §3.1): `GET /v1/plugins` gives each one's address, under
 * the API's mount; each module's default export is a UI plugin, `{name, register(registry, context)}`.
 */
import { type ApiClient, apiBaseUrl } from '../api/client';
import { createTranslator, type Translator } from '../i18n';
import type { Registry, UiContext, UiPlugin } from './index';

export interface UiModuleFailure {
  /** The server plugin whose module it is. */
  readonly plugin: string;
  /** The address it was (or would have been) imported from. */
  readonly url: string;
  readonly error: unknown;
}

export interface LoadPluginUiOptions {
  readonly client: ApiClient;
  readonly registry: Registry;
  /** The page's locale, such as `de-AT`: the plugins' `register` gets it. */
  readonly locale: string;
  /** The translator the plugins get; default: one for `locale`. */
  readonly translator?: Translator;
  /** Where the API is mounted, if not the client's base URL (`apiBaseUrl`). */
  readonly baseUrl?: string;
  /** How to import a module; default: the browser's `import()`. */
  readonly importModule?: (url: string) => Promise<unknown>;
}

export interface LoadPluginUiResult {
  /** Whether `GET /v1/plugins` was read: false before sign-in (401) or offline, so a page can try again later. */
  readonly listed: boolean;
  /** The plugins whose modules were loaded by this call. */
  readonly loaded: string[];
  /** The modules that couldn't be: each is also warned about on the console. */
  readonly failed: UiModuleFailure[];
}

/** The module addresses each registry has imported, or is importing: a module is loaded into a registry once. */
const imported = new WeakMap<Registry, Set<string>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUiPlugin(value: unknown): value is UiPlugin {
  return isRecord(value) && typeof value.name === 'string' && typeof value.register === 'function';
}

/** The address of a module as the server lists it: its own plugin's, tagged with a digest, and nothing else. */
const ADDRESS = /^\/v1\/plugins\/([a-z][a-z0-9_]*)\/ui\.js\?v=[0-9a-f]{16}$/;

function browserImport(url: string): Promise<unknown> {
  return import(/* @vite-ignore */ /* webpackIgnore: true */ url);
}

function absolute(url: string): string {
  const here = (globalThis as { location?: { href?: string } }).location?.href;
  return here ? new URL(url, here).href : url;
}

/**
 * Loads the UI modules of the server's plugins into `registry`: for each plugin `GET /v1/plugins` lists with a `ui`,
 * imports it from under the API's base and calls its default export's `register(registry, context)`. A module
 * already loaded into the registry is skipped, so calling this again (after sign-in, a user switch, a language
 * change) is safe, but its `register` isn't called again: the context it got is the first call's, with that call's
 * translator and locale. A contribution should use what it's given when it runs (a field editor's or a settings
 * panel's context), never the translator or locale it kept from `register`. A module that fails is in `failed` and
 * warned about; the others load.
 */
export async function loadPluginUi(options: LoadPluginUiOptions): Promise<LoadPluginUiResult> {
  const { client, registry, locale } = options;
  let answer: Awaited<ReturnType<typeof read>>;
  try {
    answer = await read(client, locale);
  } catch (error) {
    console.warn("Couldn't list the server's plugins for their UI modules:", error);
    return { listed: false, loaded: [], failed: [] };
  }
  const { data, response } = answer;
  if (response.status === 404) return { listed: true, loaded: [], failed: [] }; // a server without plugins
  if (!Array.isArray(data)) {
    console.warn(`Couldn't list the server's plugins for their UI modules: HTTP ${response.status}`);
    return { listed: false, loaded: [], failed: [] };
  }
  const base = (options.baseUrl ?? apiBaseUrl(client) ?? '').replace(/\/+$/, '');
  const importModule = options.importModule ?? browserImport;
  const context: UiContext = { client, translator: options.translator ?? createTranslator(locale), locale };
  let seen = imported.get(registry);
  if (!seen) {
    seen = new Set();
    imported.set(registry, seen);
  }
  const loaded: string[] = [];
  const failed: UiModuleFailure[] = [];
  const fail = (plugin: string, url: string, error: unknown) => {
    console.warn(`The UI module of the plugin ${plugin} couldn't be loaded from ${url}:`, error);
    failed.push({ plugin, url, error });
  };
  for (const plugin of data as unknown[]) {
    if (!isRecord(plugin) || typeof plugin.name !== 'string' || typeof plugin.ui !== 'string') continue;
    const { name, ui } = plugin;
    if (ADDRESS.exec(ui)?.[1] !== name) {
      fail(name, ui, new Error(`unexpected module address: ${ui}`));
      continue;
    }
    const url = absolute(base + ui);
    if (seen.has(url)) continue;
    seen.add(url);
    let found: unknown;
    try {
      found = await importModule(url);
    } catch (error) {
      seen.delete(url); // it may load next time
      fail(name, url, error);
      continue;
    }
    const exported = isRecord(found) ? found.default : undefined;
    if (!isUiPlugin(exported)) {
      fail(name, url, new Error('no UI plugin as its default export'));
      continue;
    }
    try {
      exported.register(registry, context);
    } catch (error) {
      fail(name, url, error);
      continue;
    }
    loaded.push(name);
  }
  return { listed: true, loaded, failed };
}

function read(client: ApiClient, locale: string) {
  return client.GET('/v1/plugins', { params: { query: { locale } } });
}
