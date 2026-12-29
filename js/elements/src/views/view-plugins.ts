/**
 * The UI plugins of a view (M4 spec §10), shared by the views (M5 spec §2.2): the registry and its subscription, the
 * server's plugins and their texts, the translator with those texts, and what the contributions get and give: the view's
 * context, a booking's context, a bar's line, a tooltip's lines, the toolbar's buttons and the menu's items.
 */
import { StringHelper } from '@bryntum/core-community';
import {
  type BookingContext,
  canonicalLocale,
  createTranslator,
  type DaysOf,
  type DialogOptions,
  defaultRegistry,
  isGuest,
  loadServerPlugins,
  messageLanguage,
  NO_SERVER_PLUGINS,
  pluginMessages,
  type Registry,
  type Resource,
  type ServerPlugins,
  type TimelineController,
  type Translator,
  type ViewContext,
  type WorkspaceAction,
} from '@open-scheduler/core';
import { barLine, barName, resourceNote, runAction, tooltipLines, visibleActions } from '../contributions';
import { allowedOf } from '../status';
import type { PluginMenuItem } from './booking-menu';

/** What the plugins need of their view. */
export interface PluginsHost {
  readonly controller: TimelineController | undefined;
  /** The view's API base and locale tag, once it has its options. */
  readonly options: { apiBase: string; locale: string } | undefined;
  /**
   * The window the view shows, in the display zone's wall clock; null for a view without one (the approvals inbox);
   * undefined until it shows anything.
   */
  readonly visible: { start: Date; end: Date } | null | undefined;
  toast(message: unknown, kind: unknown): void;
  dialog(options: DialogOptions): Promise<string | null>;
  reload(): Promise<void>;
  /** A plugin's action failed (it's logged): the user is told. */
  actionFailed(): void;
  /** Plugins' contributions or texts changed, and the translator has them: the view shows them. */
  textsChanged(): void;
}

/** A toolbar button a plugin contributes, its text in the view's language. */
export interface ToolbarItem {
  id: string;
  text: string;
  run: () => void;
}

export class ViewPlugins {
  readonly #host: PluginsHost;
  #registry: Registry = defaultRegistry;
  #unsubscribe: (() => void) | undefined;
  #server: ServerPlugins = NO_SERVER_PLUGINS;
  #token = 0;
  /** The API the server's plugins came from. */
  #from: string | undefined;
  #failed = false;
  /** Counts changes to plugins' texts, so the translator knows it's behind. */
  #textsVersion = 0;
  #translatorTexts = -1;
  #textsPending = false;
  #translator: Translator = createTranslator('en');
  #inDays: (days: DaysOf) => Translator = () => this.#translator;
  /** What the host's hook allows in the workspace, from the last load. */
  workspaceActions: readonly WorkspaceAction[] = [];

  constructor(host: PluginsHost) {
    this.#host = host;
  }

  get registry(): Registry {
    return this.#registry;
  }

  /** Whether the server has the plugin `name`, as it said last. */
  serves(name: string): boolean {
    return this.#server.names.has(name);
  }

  /** Another registry: on a page, its contributions show at once. */
  setRegistry(registry: Registry, connected: boolean): void {
    if (registry === this.#registry) return;
    this.#registry = registry;
    if (!connected) return;
    this.#unsubscribe?.();
    this.#unsubscribe = registry.subscribe(this.#onRegistryChange);
    this.#onRegistryChange();
  }

  /** Our messages, in the view's language, with the plugins' texts. */
  get translator(): Translator {
    return this.#translator;
  }

  t(code: string, params?: Record<string, unknown>): string {
    return this.#translator.t(code, params);
  }

  /** The view is on a page: it follows the registry (which may have changed while it was off the page). */
  connect(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = this.#registry.subscribe(this.#onRegistryChange);
    this.#textsVersion++;
  }

  /** The view left the page: it stops following the registry and forgets the server's plugins. */
  disconnect(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#token++;
    this.#server = NO_SERVER_PLUGINS;
    this.#from = undefined;
    this.#failed = false;
    this.workspaceActions = [];
  }

  /**
   * The server's plugins and their texts in `locale`'s language; then what shows from them follows. A request that
   * fails keeps what the view had from the same API (their texts perhaps in the language before), and a reload asks
   * again.
   */
  async load(locale: string): Promise<void> {
    const controller = this.#host.controller;
    const from = this.#host.options?.apiBase;
    if (!controller) return;
    const token = ++this.#token;
    const plugins = await loadServerPlugins(controller.client, messageLanguage(locale));
    if (token !== this.#token) return;
    this.#failed = plugins === null;
    if (plugins === null && from === this.#from) return;
    this.#server = plugins ?? NO_SERVER_PLUGINS; // another API's plugins aren't this one's
    this.#from = from;
    this.#textsChanged();
  }

  /** Asks for the server's plugins again if the last request failed: on a reload, and when the stream resyncs. */
  retry(): void {
    const options = this.#host.options;
    if (this.#failed && options) void this.load(options.locale);
  }

  /**
   * Our messages follow the view's locale, with the plugins' texts (M4 spec §9.3), and show times in the display zone
   * once it's known.
   */
  syncTranslator(locale: string): void {
    const zone = this.#host.controller?.zone;
    const current = this.#translator;
    const tag = canonicalLocale(locale);
    if (current.locale === tag && current.timeZone === zone && this.#translatorTexts === this.#textsVersion) return;
    this.#translatorTexts = this.#textsVersion;
    const messages = pluginMessages(this.#registry, this.#server, messageLanguage(tag));
    const wording = { ...(zone === undefined ? {} : { timeZone: zone }), messages };
    this.#translator = createTranslator(locale, wording);
    this.#inDays = (days) => createTranslator(locale, { ...wording, days });
  }

  /** The translator for what is said about bookings of a type (its id): one of a type of days has them as days. */
  wordsFor(type: string | undefined): Translator {
    const days = type === undefined ? null : this.#host.controller?.daysOf(type);
    return days ? this.#inDays(days) : this.#translator;
  }

  /** What a contribution about the view gets (spec §10.2); undefined until a workspace shows. */
  viewContext(): ViewContext | undefined {
    const controller = this.#host.controller;
    const visible = this.#host.visible;
    if (!controller || visible === undefined) return undefined;
    return {
      workspaceId: controller.workspaceId,
      workspace: structuredClone(controller.workspace),
      actions: [...this.workspaceActions],
      // Bryntum's dates show the display zone's wall clock; a contribution gets the instants they mean.
      range: visible && { start: controller.fromDisplay(visible.start), end: controller.fromDisplay(visible.end) },
      client: controller.client,
      translator: this.#translator,
      t: (code, params) => this.#translator.t(code, params),
      toast: (message, kind) => this.#host.toast(message, kind),
      dialog: (options) => this.#host.dialog(options),
      reload: () => this.#host.reload(),
    };
  }

  /**
   * What a contribution about a booking gets: copies of the booking as the view last saw it and of its type, and what
   * the user may do with it. None for a booking the controller doesn't know. The view leaves out records that aren't
   * the workspace's saved bookings.
   */
  bookingContext(id: string, allowed: unknown): BookingContext | undefined {
    const controller = this.#host.controller;
    const booking = controller?.known(id);
    const view = this.viewContext();
    if (!controller || !booking || !view) return undefined;
    const type = controller.bookingTypes.find((known) => known.id === booking.booking_type_id);
    return {
      ...view,
      booking: structuredClone(booking),
      type: type && structuredClone(type),
      allowed: allowedOf(allowed),
      personName: (person) => {
        if (isGuest(person)) return this.#translator.t('ui.visitor');
        // The controller gives an id back for one the read didn't name.
        const name = person === null ? '' : controller.nameOf(person);
        return name === person ? '' : name;
      },
    };
  }

  /** A plugin's name for a booking's bar, plain text; '' for none: its type's names it. */
  barName(context: () => BookingContext | undefined): string {
    const active = this.#server.names;
    if (this.#registry.list('barName', active).length === 0) return '';
    const ctx = context();
    return ctx ? barName(this.#registry, active, ctx) : '';
  }

  /** What a plugin says under a resource's name in its row, plain text; '' for nothing. */
  resourceNote(resource: () => Resource | undefined): string {
    const active = this.#server.names;
    if (this.#registry.list('resourceNote', active).length === 0) return '';
    const [about, view] = [resource(), this.viewContext()];
    if (!about || !view) return '';
    return resourceNote(this.#registry, active, { ...view, resource: structuredClone(about) });
  }

  /** A plugin's second line on a booking's bar, or ''. */
  barLine(context: () => BookingContext | undefined): string {
    const active = this.#server.names;
    if (this.#registry.list('barText', active).length === 0) return '';
    const ctx = context();
    return ctx ? barLine(this.#registry, active, ctx, StringHelper.encodeHtml) : '';
  }

  /** Plugins' lines in a booking's tooltip. */
  tooltipLines(context: () => BookingContext | undefined): string[] {
    const active = this.#server.names;
    if (this.#registry.list('tooltipLines', active).length === 0) return [];
    const ctx = context();
    return ctx ? tooltipLines(this.#registry, active, ctx, StringHelper.encodeHtml) : [];
  }

  /** The booking actions plugins offer for a booking, in the view's language (M4 spec §10.2). */
  menuItems(context: () => BookingContext | undefined): PluginMenuItem[] {
    const actions = this.#registry.list('bookingActions', this.#server.names);
    if (actions.length === 0) return [];
    const ctx = context();
    if (!ctx) return [];
    return visibleActions(this.#registry, actions, ctx).map((action) => ({
      text: this.t(action.label),
      run: () => void runAction(this.#registry, action, ctx, () => this.#host.actionFailed()),
    }));
  }

  /** The toolbar's buttons: the toolbar actions visible now, in the view's language (spec §10.3). */
  toolbarItems(): ToolbarItem[] {
    const ctx = this.viewContext();
    const actions = this.#registry.list('toolbarActions', this.#server.names);
    const shown = ctx && actions.length > 0 ? visibleActions(this.#registry, actions, ctx) : [];
    return shown.map((action) => ({
      id: action.id,
      text: this.t(action.label),
      run: () => {
        const now = this.viewContext();
        if (now) void runAction(this.#registry, action, now, () => this.#host.actionFailed());
      },
    }));
  }

  /** The registry changed: what shows from it follows, once however many contributions changed together. */
  #onRegistryChange = (): void => {
    if (this.#textsPending) return;
    this.#textsPending = true;
    queueMicrotask(() => {
      this.#textsPending = false;
      this.#textsChanged();
    });
  };

  /** Plugins' contributions or texts changed: the translator takes the texts again, and the view shows them. */
  #textsChanged(): void {
    this.#textsVersion++;
    const options = this.#host.options;
    if (!options) return;
    this.syncTranslator(options.locale);
    this.#host.textsChanged();
  }
}
