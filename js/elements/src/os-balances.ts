/**
 * `<os-balances>` (M8 spec §4.7): a person's quota balances in one workspace (allowance, full
 * allowance when pro-rated, used, what waits, left, what expires when) and the bridge days they could take. Native
 * markup, no Bryntum widget: it reads through `loadBalances` and draws the result.
 */
import {
  type ApiClient,
  createApiClient,
  createTranslator,
  defaultRegistry,
  isProblem,
  messageLanguage,
  NO_SERVER_PLUGINS,
  networkProblem,
  type Problem,
  pluginMessages,
  type Registry,
  subscribe,
  type Translator,
  usedWithoutRequested,
} from '@open-scheduler/core';
import { sharedSheet, viewSheets } from './assets';
import { type BalanceRow, type Balances, type Bridge, loadBalances } from './balances/model';
import own from './balances/styles.css?inline';
import { emit } from './events';
import { Narrow } from './narrow';
import type { HeaderSource } from './options';
import { parseLocale } from './options';
import { parseTheme, showTheme, type Theme } from './theme';

export const BALANCES_ATTRIBUTES = [
  'api-base',
  'workspace',
  'resource',
  'date',
  'locale',
  'theme',
  'credentials',
  'live',
  'bridge-days',
  'limit',
] as const;

/** The cards shown before "Show all": a row of them on a wide page. */
export const DEFAULT_LIMIT = 4;

/** Milliseconds a burst of live changes waits before the balances are read again (decision 28). */
export const REFRESH_MS = 500;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

interface BalancesOptions {
  apiBase: string;
  workspace: string;
  resource: string | undefined;
  date: string | undefined;
  locale: string;
  credentials: RequestCredentials;
  live: boolean;
  bridgeDays: boolean;
  limit: number;
}

function off(value: string | null): boolean {
  return ['false', 'off'].includes(value?.trim().toLowerCase() ?? '');
}

function readBalancesOptions(read: (name: string) => string | null): BalancesOptions | undefined {
  const text = (name: string) => read(name)?.trim() ?? '';
  if (!text('api-base') || !text('workspace')) return undefined;
  const date = text('date');
  return {
    apiBase: text('api-base'),
    workspace: text('workspace'),
    resource: text('resource') || undefined,
    date: DAY.test(date) ? date : undefined,
    locale: parseLocale(read('locale')),
    credentials: text('credentials') === 'include' ? 'include' : 'same-origin',
    live: !off(read('live')),
    bridgeDays: !off(read('bridge-days')),
    limit: /^[1-9]\d*$/.test(text('limit')) ? Number(text('limit')) : DEFAULT_LIMIT,
  };
}

function sheets(theme: Theme): CSSStyleSheet[] {
  return [...viewSheets(theme), sharedSheet('balances-own', own)];
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
}

export class OsBalances extends HTMLElement {
  static readonly observedAttributes: readonly string[] = BALANCES_ATTRIBUTES;

  readonly #root: ShadowRoot;
  readonly #frame: HTMLElement;
  #narrow: Narrow | undefined;
  #getHeaders: HeaderSource | undefined;
  #registry: Registry = defaultRegistry;
  #unsubscribe: (() => void) | undefined;
  /** The registry changed since the translator was made. */
  #reworded = true;
  #client: ApiClient | undefined;
  #clientKey = '';
  #options: BalancesOptions | undefined;
  #t: Translator = createTranslator('en');
  #scheduled = false;
  #loadToken = 0;
  #live: AbortController | undefined;
  #liveKey = '';
  #refresh: ReturnType<typeof setTimeout> | undefined;
  #shown: Balances | undefined;
  /** "Show all" was pressed, for this workspace and resource. */
  #all = false;
  readonly #toggle: HTMLButtonElement;
  #failed = false;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.adoptedStyleSheets = sheets(parseTheme(this.getAttribute('theme')));
    this.#frame = element('section', 'osb');
    this.#root.append(this.#frame);
    this.#toggle = element('button', 'os-toolbar-button osb-toggle');
    this.#toggle.type = 'button';
    this.#toggle.addEventListener('click', () => {
      if (this.#toggle.hasAttribute('aria-busy')) return; // a hundred budgets take a moment
      this.#all = !this.#all;
      this.#toggle.setAttribute('aria-busy', 'true');
      void this.#load().finally(() => {
        this.#toggle.removeAttribute('aria-busy');
      });
    });
  }

  /** Extra request headers, e.g. `() => ({ Authorization: 'Bearer …' })`. Never put tokens in attributes. */
  get getHeaders(): HeaderSource | undefined {
    return this.#getHeaders;
  }

  set getHeaders(value: HeaderSource | undefined) {
    this.#getHeaders = value;
    this.#clientKey = '';
    this.#schedule();
  }

  /** The UI registry whose texts the element says (M4 spec §10.3); `defaultRegistry` unless set. */
  get registry(): Registry {
    return this.#registry;
  }

  set registry(value: Registry | null | undefined) {
    const next = value ?? defaultRegistry;
    if (next === this.#registry) return;
    this.#registry = next;
    if (this.isConnected) this.#follow();
    this.#reword();
  }

  /** What the element shows: its rows and bridge days, after the last read. */
  get balances(): Balances | undefined {
    return this.#shown;
  }

  connectedCallback(): void {
    this.#narrow ??= new Narrow(
      this.#frame,
      (narrow) => this.#frame.classList.toggle('osb-narrow', narrow),
      this.#frame.classList.contains('osb-narrow'),
    );
    for (const name of ['getHeaders', 'registry']) {
      if (!Object.hasOwn(this, name)) continue;
      const own = this as unknown as Record<string, unknown>;
      const value = own[name];
      delete own[name];
      own[name] = value;
    }
    this.#follow();
    this.ownerDocument.addEventListener('visibilitychange', this.#onVisibility);
    this.#schedule();
  }

  disconnectedCallback(): void {
    this.#narrow?.disconnect();
    this.#narrow = undefined;
    this.ownerDocument.removeEventListener('visibilitychange', this.#onVisibility);
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#reworded = true; // it may change while nobody listens
    this.#stopLive();
    this.#loadToken++;
  }

  #follow(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = this.#registry.subscribe(() => this.#reword());
  }

  #reword(): void {
    this.#reworded = true;
    this.#schedule();
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue) return;
    if (name === 'theme') {
      const theme = parseTheme(newValue);
      showTheme(this.#root, sheets(theme), theme);
      return;
    }
    this.#schedule();
  }

  /** Reads the balances again, e.g. after the host changed bookings through the API. */
  async reload(): Promise<void> {
    await this.#load();
  }

  /** Several attribute changes in one task apply together. */
  #schedule(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.isConnected) this.#apply();
    });
  }

  #apply(): void {
    const options = readBalancesOptions((name) => this.getAttribute(name));
    const before = this.#options;
    this.#options = options;
    if (before?.workspace !== options?.workspace || before?.resource !== options?.resource) this.#all = false;
    if (!options) {
      this.#stopLive();
      return;
    }
    if (this.#t.locale !== options.locale || this.#reworded) {
      this.#reworded = false;
      const messages = pluginMessages(this.#registry, NO_SERVER_PLUGINS, messageLanguage(options.locale));
      this.#t = createTranslator(options.locale, { messages });
    }
    const key = `${options.apiBase}\n${options.credentials}`;
    if (!this.#client || key !== this.#clientKey) {
      this.#clientKey = key;
      this.#client = createApiClient({
        baseUrl: options.apiBase,
        credentials: options.credentials,
        ...(this.#getHeaders ? { getHeaders: this.#getHeaders } : {}),
      });
      this.#liveKey = '';
    }
    void this.#load();
    this.#syncLive();
  }

  /**
   * Follows the workspace's stream while `live` is on, the element is on a page and its tab shows (as the views do:
   * a browser allows few connections per server), and only one stream at a time.
   */
  #syncLive(): void {
    const options = this.#options;
    const client = this.#client;
    const following = options?.live && client && this.isConnected && this.ownerDocument.visibilityState !== 'hidden';
    const liveKey = following ? `${this.#clientKey}\n${options.workspace}` : '';
    if (liveKey === this.#liveKey) return;
    this.#stopLive();
    if (following) {
      this.#liveKey = liveKey;
      this.#startLive(client, options.workspace);
    }
  }

  /** The tab was hidden, or shows again: the stream goes, or comes back and reads once for what it missed. */
  #onVisibility = (): void => {
    if (this.ownerDocument.visibilityState === 'hidden') {
      this.#stopLive();
      return;
    }
    const was = this.#liveKey;
    this.#syncLive();
    if (this.#liveKey && this.#liveKey !== was) this.#refreshSoon();
  };

  async #load(): Promise<void> {
    const options = this.#options;
    const client = this.#client;
    if (!options || !client) return;
    const token = ++this.#loadToken;
    try {
      const found = await loadBalances(client, {
        workspace: options.workspace,
        resource: options.resource,
        date: options.date,
        bridgeDays: options.bridgeDays,
        limit: this.#all ? undefined : options.limit,
        locale: options.locale,
      });
      if (token !== this.#loadToken) return;
      this.#failed = false;
      this.#shown = found;
      this.#render(found);
      emit(this, 'os-loaded', {});
    } catch (error) {
      if (token !== this.#loadToken) return;
      const problem: Problem = isProblem(error) ? error : networkProblem(error);
      this.#failed = true;
      // "Show all" that failed: the cards stay as they were, and the button works again. `os-error` says why.
      if (this.#toggle.hasAttribute('aria-busy')) this.#all = !this.#all;
      else this.#renderFailure();
      emit(this, 'os-error', { problem, message: this.#t.formatProblem(problem) });
    }
  }

  #startLive(client: ApiClient, workspace: string): void {
    const controller = new AbortController();
    this.#live = controller;
    void subscribe(
      client,
      workspace,
      {
        ops: () => this.#refreshSoon(),
        // A `restart` (the stream lost its place): read again, and follow from now in a new stream; this one ends.
        resync: async () => {
          if (this.#live === controller) {
            const key = this.#liveKey;
            this.#stopLive();
            this.#liveKey = key;
            this.#startLive(client, workspace);
            this.#refreshSoon();
          }
          throw new Error('restarted');
        },
      },
      { signal: controller.signal },
    );
  }

  #stopLive(): void {
    this.#live?.abort();
    this.#live = undefined;
    this.#liveKey = '';
    if (this.#refresh !== undefined) clearTimeout(this.#refresh);
    this.#refresh = undefined;
  }

  #refreshSoon(): void {
    if (this.#refresh !== undefined) clearTimeout(this.#refresh);
    this.#refresh = setTimeout(() => {
      this.#refresh = undefined;
      if (this.isConnected) void this.#load();
    }, REFRESH_MS);
  }

  #amount(value: number, unit: string): string {
    return this.#t.t('ui.balances.amount', { amount: value, unit });
  }

  #day(day: string): string {
    const [year, month, date] = day.split('-').map(Number) as [number, number, number];
    return new Intl.DateTimeFormat(this.#t.locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
      new Date(Date.UTC(year, month - 1, date)),
    );
  }

  #render(found: Balances): void {
    const focused = this.#root.activeElement === this.#toggle;
    this.hidden = found.rows.length === 0;
    const t = this.#t;
    const heading = element('div', 'osb-heading');
    heading.append(element('h2', '', t.t('ui.balances.title')));
    const list = element('ul', 'osb-rows');
    for (const row of found.rows) list.append(this.#row(row));
    const parts: HTMLElement[] = [heading, list];
    if (found.more || (this.#all && found.rows.length > (this.#options?.limit ?? DEFAULT_LIMIT))) {
      this.#toggle.textContent = t.t(this.#all ? 'ui.balances.show_fewer' : 'ui.balances.show_all');
      heading.append(this.#toggle);
    }
    if (found.bridges.length) {
      const title = element('h3', '', t.t('ui.balances.bridges'));
      const bridges = element('ul', 'osb-bridges');
      for (const bridge of found.bridges) bridges.append(this.#bridge(bridge));
      parts.push(title, bridges);
    }
    this.#frame.replaceChildren(...parts);
    if (focused && this.#toggle.isConnected) this.#toggle.focus(); // it left the page for a moment
  }

  #row({ quota, balance, prorated }: BalanceRow): HTMLElement {
    const t = this.#t;
    const unit = quota.unit;
    const item = element('li', 'osb-row');
    item.dataset.quota = quota.id;
    const group = quota.per === 'group' ? (balance.subject_name ?? balance.subject) : undefined;
    item.append(element('h3', '', group === undefined ? quota.name : `${quota.name} · ${group}`));
    item.append(element('div', 'osb-left', t.t('ui.balances.left', { amount: this.#amount(balance.remaining, unit) })));
    const { period_start: start, period_end: end } = balance;
    if (start && end) {
      item.append(
        element('div', 'osb-period', t.t('ui.balances.period', { start: this.#day(start), end: this.#day(end) })),
      );
    }
    const detail = element('ul', 'osb-detail');
    const line = (text: string, className = '') => detail.append(element('li', className, text));
    if (balance.allowance !== null) {
      const allowance = this.#amount(balance.allowance, unit);
      const full = balance.allowance_full;
      line(
        prorated && full !== null && full !== undefined
          ? t.t('ui.balances.allowance_of_full', { amount: allowance, full: this.#amount(full, unit) })
          : t.t('ui.balances.allowance', { amount: allowance }),
      );
    }
    if (balance.granted) line(t.t('ui.balances.granted', { amount: this.#amount(balance.granted, unit) }));
    if (balance.deducted) line(t.t('ui.balances.deducted', { amount: this.#amount(balance.deducted, unit) }));
    line(t.t('ui.balances.used', { amount: this.#amount(usedWithoutRequested(balance), unit) }));
    if (balance.requested) {
      line(t.t('ui.balances.requested', { amount: this.#amount(balance.requested, unit) }));
    }
    for (const expiring of balance.expiring) {
      line(
        t.t('ui.balances.expires', { amount: this.#amount(expiring.amount, unit), date: this.#day(expiring.on) }),
        'osb-expiring',
      );
    }
    item.append(detail);
    return item;
  }

  #bridge(bridge: Bridge): HTMLElement {
    const t = this.#t;
    const item = element('li', 'osb-bridge');
    const dates = new Intl.ListFormat(t.locale, { type: 'conjunction' }).format(bridge.take.map((d) => this.#day(d)));
    item.append(
      element('strong', '', t.t('ui.balances.bridge', { take: bridge.take.length, off: bridge.off.days })),
      document.createTextNode(' · '),
      element('span', '', t.t('ui.balances.bridge_take', { dates })),
      document.createTextNode(' · '),
      element(
        'span',
        'osb-period',
        t.t('ui.balances.bridge_span', {
          from: this.#day(bridge.off.from),
          to: this.#day(bridge.off.to),
          holidays: new Intl.ListFormat(t.locale, { type: 'conjunction' }).format(bridge.holidays),
        }),
      ),
    );
    return item;
  }

  #renderFailure(): void {
    this.hidden = false;
    this.#frame.replaceChildren(element('p', 'osb-error', this.#t.t('ui.balances.failed')));
  }

  /** Whether the last read failed (for tests and hosts that check). */
  get failed(): boolean {
    return this.#failed;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'os-balances': OsBalances;
  }
}
