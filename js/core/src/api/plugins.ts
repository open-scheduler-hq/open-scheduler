/**
 * The server's plugins as the UI needs them (M4 spec §9.3, §10.3): their names, which a UI contribution's `requires`
 * names, and their texts in a locale. A server without `GET /v1/plugins` (404) has none. Any other failure is logged
 * and answers null: the page works without them, and a page that had them keeps them until a later request succeeds.
 */
import { messages as builtIn, type Locale, type Messages } from '../i18n';
import type { Registry } from '../registry';
import type { ApiClient } from './client';

export interface ServerPlugins {
  /** The active plugins' names. */
  readonly names: ReadonlySet<string>;
  /** The field types the active plugins bring (M4 spec §7): a field of another plugin's type can't be edited. */
  readonly fieldTypes: ReadonlySet<string>;
  /** Their texts, in the locale they were read in. */
  readonly messages: Messages;
}

export const NO_SERVER_PLUGINS: ServerPlugins = Object.freeze({
  names: new Set<string>(),
  fieldTypes: new Set<string>(),
  messages: Object.freeze({}),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The server's plugins, with their texts in `locale` (the server falls back to English key by key); `null` when the
 * request failed, other than with a 404 (the caller keeps what it had, and may ask again later).
 */
export async function loadServerPlugins(client: ApiClient, locale: Locale): Promise<ServerPlugins | null> {
  let answer: Awaited<ReturnType<typeof read>>;
  try {
    answer = await read(client, locale);
  } catch (error) {
    console.warn("Couldn't read the server's plugins:", error);
    return null;
  }
  const { data, response } = answer;
  if (response.status === 404) return NO_SERVER_PLUGINS;
  if (!Array.isArray(data)) {
    console.warn(`Couldn't read the server's plugins: HTTP ${response.status}`);
    return null;
  }
  const names = new Set<string>();
  const fieldTypes = new Set<string>();
  const texts: [string, string][] = [];
  for (const plugin of data as unknown[]) {
    if (!isRecord(plugin) || typeof plugin.name !== 'string') continue;
    names.add(plugin.name);
    if (Array.isArray(plugin.field_types)) {
      for (const type of plugin.field_types) if (typeof type === 'string') fieldTypes.add(type);
    }
    if (!isRecord(plugin.messages)) continue;
    for (const [code, text] of Object.entries(plugin.messages)) if (typeof text === 'string') texts.push([code, text]);
  }
  return { names, fieldTypes, messages: Object.fromEntries(texts) }; // fromEntries: any key is a key, even `__proto__`
}

function read(client: ApiClient, locale: Locale) {
  return client.GET('/v1/plugins', { params: { query: { locale } } });
}

/**
 * The catalogs a translator lays over its own (spec §9.3), in order: the registry's English texts (for keys the
 * locale lacks: never over the locale's own text of a core key), the server plugins' texts in the locale, then the
 * registry's texts in the locale, so a key in the registry wins. A contribution's locale counts by its language
 * (`de-AT` is `de`); contributions that require a plugin the server lacks are left out.
 */
export function pluginMessages(registry: Registry, server: ServerPlugins, locale: Locale): Messages[] {
  const english: [string, string][] = [];
  const local: [string, string][] = [];
  // The locale's own texts, which an English rewording doesn't replace; in English, the rewording is the locale's.
  const own = new Set(locale === 'en' ? [] : Object.keys(builtIn[locale]));
  for (const contribution of registry.list('messages', server.names)) {
    const read = registry.attempt(contribution, () => ({
      language: contribution.locale.toLowerCase().split(/[-_]/)[0],
      entries: Object.entries(contribution.entries),
    }));
    if (!read) continue;
    if (read.language === 'en') english.push(...read.entries.filter(([code]) => !own.has(code)));
    if (read.language === locale) local.push(...read.entries);
  }
  return [Object.fromEntries(english), server.messages, Object.fromEntries(local)];
}
