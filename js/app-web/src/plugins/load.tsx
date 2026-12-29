/**
 * The server plugins' UI: their UI modules load into the registry once per organization
 * and language (`loadPluginUi`), and their texts (`loadServerPlugins`, `pluginMessages`) become the translator's
 * layers. Their user settings panels are listed beside the organization's settings. The elements' built-in UI plugins
 * (`csv`, `ics`) are on the registry from the start, from `@open-scheduler/elements/plugins`, which needs no Bryntum.
 */
import {
  defaultRegistry,
  type LoadPluginUiResult,
  loadPluginUi,
  loadServerPlugins,
  type Messages,
  pluginMessages,
  type Registry,
  type ServerPlugins,
  type SettingsPanelContribution,
} from '@open-scheduler/core';
import { csvUi, icsUi } from '@open-scheduler/elements/plugins';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';

export interface PluginHost {
  /** Where the plugins go: core's default registry, which the elements read. */
  readonly registry: Registry;
  /** How a UI module is imported; by default the browser's `import()`. */
  readonly importModule?: (url: string) => Promise<unknown>;
}

interface PluginsState {
  readonly host: PluginHost;
  /** The server's plugins by organization and language, once read. */
  readonly loaded: ReadonlyMap<string, ServerPlugins>;
  /** The keys whose plugins couldn't be read. */
  readonly failed: ReadonlySet<string>;
  /**
   * Reads the plugins of `key` with `run`, unless they're read or being read. `asked`: somebody pressed "Try again", so
   * should the read under way fail, they are read once more.
   */
  load(key: string, run: () => Promise<ServerPlugins | null>, asked?: boolean): void;
  /** The texts of `server` as the translator's layers, the same array until the registry changes. */
  layersOf(server: ServerPlugins): readonly Messages[];
  /** Counts the registry's changes. */
  readonly version: number;
  /** The plugins whose UI module didn't load. */
  readonly withoutUi: ReadonlySet<string>;
  /** What a call of `loadPluginUi` said. */
  noteUi(result: Pick<LoadPluginUiResult, 'loaded' | 'failed'>): void;
  /** How many parts of the page say themselves that the plugins couldn't be read (`useSaysFailed`). */
  readonly saying: number;
  setSaying(change: (before: number) => number): void;
}

const PluginsContext = createContext<PluginsState | null>(null);

export function PluginsProvider(props: { host?: PluginHost | undefined; children: ReactNode }) {
  const { language } = useI18n();
  const [host] = useState(() => {
    const found = props.host ?? { registry: defaultRegistry };
    found.registry.use(csvUi);
    found.registry.use(icsUi);
    return found;
  });
  const [version, setVersion] = useState(0);
  useEffect(() => host.registry.subscribe(() => setVersion((value) => value + 1)), [host]);
  const [loaded, setLoaded] = useState<ReadonlyMap<string, ServerPlugins>>(() => new Map());
  const pending = useRef(new Set<string>());
  const done = useRef(new Set<string>());
  const again = useRef(new Set<string>());
  const layers = useRef(new WeakMap<ServerPlugins, { version: number; layers: readonly Messages[] }>());
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [saying, setSaying] = useState(0);
  const [withoutUi, setWithoutUi] = useState<ReadonlySet<string>>(() => new Set());
  // One in neither list was loaded before, or can't be: its module came, but isn't a plugin's.
  const noteUi = useCallback(({ loaded, failed }: Pick<LoadPluginUiResult, 'loaded' | 'failed'>) => {
    if (loaded.length === 0 && failed.length === 0) return;
    const came = new Set(loaded);
    setWithoutUi(
      (before) => new Set([...before, ...failed.map(({ plugin }) => plugin)].filter((name) => !came.has(name))),
    );
  }, []);
  // A failed read is tried again by the next page that needs it, or by `retry`.
  const load = useCallback((key: string, run: () => Promise<ServerPlugins | null>, asked = false) => {
    if (done.current.has(key)) return;
    if (pending.current.has(key)) {
      if (asked) again.current.add(key);
      return;
    }
    pending.current.add(key);
    setFailed((before) => (before.has(key) ? new Set([...before].filter((item) => item !== key)) : before));
    const read = async (): Promise<void> => {
      const server = await run().catch(() => null);
      if (!server && again.current.delete(key)) return read();
      again.current.delete(key);
      pending.current.delete(key);
      if (!server) return setFailed((before) => new Set([...before, key]));
      done.current.add(key);
      setLoaded((before) => new Map(before).set(key, server));
    };
    void read();
  }, []);
  const value = useMemo<PluginsState>(() => {
    const layersOf = (server: ServerPlugins) => {
      const found = layers.current.get(server);
      if (found?.version === version) return found.layers;
      // The server's plugins were read in one language: theirs.
      const made = pluginMessages(host.registry, server, language);
      layers.current.set(server, { version, layers: made });
      return made;
    };
    return { host, version, loaded, failed, load, layersOf, withoutUi, noteUi, saying, setSaying };
  }, [host, version, loaded, failed, load, language, withoutUi, noteUi, saying]);
  return <PluginsContext.Provider value={value}>{props.children}</PluginsContext.Provider>;
}

export interface Plugins {
  /** The registry the plugins are on. */
  readonly registry: Registry;
  /** The organization's plugins, once read. */
  readonly server: ServerPlugins | null;
  /** Whether their texts are the translator's: a panel mounts only then, so it mounts once, with them. */
  readonly ready: boolean;
  /** Whether they couldn't be read; `retry` reads them again, also when the read under way is yet to fail. */
  readonly failed: boolean;
  retry(): void;
  /** Those whose UI module didn't load, so what it adds to the pages is missing; `retryUi` tries them again. */
  readonly withoutUi: readonly string[];
  retryUi(): Promise<void>;
  /** Their user settings panels, in the registry's order. */
  readonly panels: readonly SettingsPanelContribution[];
  /** Their settings panels of `scope` (spec §3.2: the tenant's in the admin screens, a workspace's in its own). */
  panelsFor(scope: SettingsPanelContribution['scope']): readonly SettingsPanelContribution[];
}

/** The plugins of `organization` (null: none), read once per organization and language; their texts are applied. */
export function usePlugins(organization: string | null): Plugins {
  const state = useContext(PluginsContext);
  if (!state) throw new Error('usePlugins needs a PluginsProvider above it');
  const { library } = useClients();
  const { tag, language, translator, layers: current, setLayers } = useI18n();
  const { host, load, loaded, failed, version, layersOf, noteUi } = state;
  const key = organization === null ? null : `${organization}\n${language}`;
  // The tag and translator the modules get when they load; a later change doesn't load them again.
  const latest = useRef({ tag, translator });
  latest.current = { tag, translator };

  const readUi = useCallback(async () => {
    const result = await loadPluginUi({
      client: library,
      registry: host.registry,
      locale: latest.current.tag,
      translator: latest.current.translator,
      ...(host.importModule ? { importModule: host.importModule } : {}),
    });
    noteUi(result);
  }, [library, host, noteUi]);
  const read = useCallback(async () => {
    await readUi();
    return loadServerPlugins(library, language);
  }, [library, readUi, language]);
  useEffect(() => {
    if (key !== null) load(key, read);
  }, [key, load, read]);
  const retry = useCallback(() => {
    if (key !== null) load(key, read, true);
  }, [key, load, read]);

  const server = key === null ? null : (loaded.get(key) ?? null);
  const layers = server ? layersOf(server) : null;
  useEffect(() => {
    if (layers && layers !== current) setLayers(layers);
  }, [layers, current, setLayers]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the registry is mutable; `version` counts its changes
  const all = useMemo(
    () => (server ? host.registry.list('settingsPanels', server.names) : []),
    [server, host, version],
  );
  const withoutUi = useMemo(
    () => (server ? [...server.names].filter((name) => state.withoutUi.has(name)) : []),
    [server, state.withoutUi],
  );
  const panels = useMemo(() => all.filter((panel) => panel.scope === 'user'), [all]);
  const panelsFor = useCallback(
    (scope: SettingsPanelContribution['scope']) => all.filter((panel) => panel.scope === scope),
    [all],
  );
  return {
    registry: host.registry,
    server,
    ready: layers !== null && layers === current,
    failed: key !== null && failed.has(key),
    retry,
    withoutUi,
    retryUi: readUi,
    panels,
    panelsFor,
  };
}

/**
 * For a part that says itself that the plugins couldn't be read, while `says`: the notice over the pages leaves it to
 * that part.
 */
export function useSaysFailed(says = true): void {
  const setSaying = useContext(PluginsContext)?.setSaying;
  useLayoutEffect(() => {
    if (!says) return;
    setSaying?.((before) => before + 1);
    return () => setSaying?.((before) => before - 1);
  }, [setSaying, says]);
}

/** Whether a part of the page says itself that the plugins couldn't be read. */
export function useFailureIsSaid(): boolean {
  return (useContext(PluginsContext)?.saying ?? 0) > 0;
}

/** A message's code ("shelf.desks.name"), and no text to read. */
const CODE = /^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/;

/**
 * The text of the message `key`, or `fallback` when the translator has none. By default that is a contribution's title
 * as it is when it is plain text, and nothing for a message's code, which nobody is to read.
 */
export function keyOrText(
  t: (code: string) => string,
  key: string,
  fallback: string = CODE.test(key) ? '' : key,
): string {
  const text = t(key);
  return key !== 'unknown' && text === t('unknown') ? fallback : text;
}

/** The name a plugin gives one of its parts by the message `key`: without its text, a neutral word for such a part. */
export function nameOf(
  t: (code: string) => string,
  key: string,
  part: 'product' | 'page' | 'panel' | 'notice' | 'channel',
): string {
  return keyOrText(t, key) || t(`app.unnamed.${part}`);
}

/**
 * What a plugin is called and what it is for, by its texts `<plugin>.plugin.name` and `<plugin>.plugin.about`: without
 * them its own name, which the server's settings know it by, and nothing.
 */
export function pluginText(t: (code: string) => string, plugin: string): { name: string; about: string | null } {
  return {
    name: keyOrText(t, `${plugin}.plugin.name`, plugin),
    about: keyOrText(t, `${plugin}.plugin.about`, '') || null,
  };
}
