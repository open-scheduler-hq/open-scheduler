/**
 * The calendar-feeds panel of the user's settings: the user's feeds with their workspaces,
 * what they show and when a calendar app last fetched them; "New address" (the old one stops working; the new one is
 * shown once, with "Copy") and "Delete", each after asking in the panel. Feeds are made with "Subscribe" in a
 * workspace's toolbar, or beside the panel by a host that then has it read them again (`onReload`). Each row names its
 * feed's id (`data-row`). Its cleanup removes its listeners and stops its requests.
 */
import {
  type ApiClient,
  networkProblem,
  type Problem,
  problemFromResponse,
  type SettingsPanelContext,
  type SettingsPanelContribution,
} from '@open-scheduler/core';
import { appLink, FEEDS, feedAddress } from './ics-address';

/** The feeds and workspaces read a page at a time. */
const PAGE = 200;
/** The most resources one read may name. */
const IDS = 100;
/** The most resources a feed is described by; of a longer list, how many more there are. */
const NAMED = 3;
/** At most this many pages of either: a guard, not a goal. */
const MAX_PAGES = 50;

interface Feed {
  readonly id: string;
  readonly name: string;
  readonly workspace_ids: readonly string[];
  readonly resource_ids: readonly string[];
  readonly mine: boolean;
  readonly for_me: boolean;
  readonly details: boolean;
  readonly last_fetched_at?: string | null;
}

type Answer<T> = { data?: T; error?: unknown; response: Response };

class Refused extends Error {
  constructor(readonly problem: Problem) {
    super(problem.code);
  }
}

/** An answer's data, or a `Refused` with its problem (a failed request's too). */
async function read<T>(call: () => Promise<Answer<T>>): Promise<{ data: T; response: Response }> {
  let answer: Answer<T>;
  try {
    answer = await call();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new Refused(networkProblem(error));
  }
  if (!answer.response.ok || answer.data === undefined) {
    if (answer.response.ok) return { data: undefined as T, response: answer.response }; // 204
    throw new Refused(problemFromResponse(answer.response, answer.error));
  }
  return { data: answer.data, response: answer.response };
}

async function readAll<T>(page: (cursor: string | undefined) => Promise<{ items: T[]; next_cursor?: string | null }>) {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let count = 0; count < MAX_PAGES; count += 1) {
    const found = await page(cursor);
    items.push(...found.items);
    if (!found.next_cursor) break;
    cursor = found.next_cursor;
  }
  return items;
}

/** Whose bookings a feed has: the owner's own, those and what they entered for others, or everyone's. */
function whose(feed: Feed): string {
  if (feed.for_me) return 'ui.ics.mine';
  return feed.mine ? 'ui.ics.feeds_entered' : 'ui.ics.feeds_all';
}

export const icsFeedsPanel: SettingsPanelContribution = {
  id: 'ics.feeds',
  plugin: 'ics-ui',
  requires: 'ics',
  scope: 'user',
  title: 'ui.ics.feeds_title',
  mount(element, ctx) {
    const controller = new AbortController();
    const panel = new FeedsPanel(element, ctx, controller.signal);
    const stop = ctx.onReload?.(() => panel.load());
    void panel.load();
    return () => {
      stop?.();
      controller.abort();
    };
  },
};

class FeedsPanel {
  readonly #status = node('p');
  readonly #body = node('div');
  readonly #list = node('ul');
  /** Counts the reads: what the last one found shows. */
  #turn = 0;

  constructor(
    element: HTMLElement,
    private readonly ctx: SettingsPanelContext,
    private readonly signal: AbortSignal,
  ) {
    this.#status.setAttribute('role', 'status');
    this.#status.className = 'os-ics-feeds-status';
    this.#status.tabIndex = -1; // where the keyboard goes once the last feed is deleted
    this.#list.className = 'os-ics-feeds';
    this.#body.textContent = this.#t('ui.form.loading');
    element.replaceChildren(this.#status, this.#body, this.#list);
  }

  #t(code: string, params?: Record<string, string | number>): string {
    return this.ctx.translator.t(code, params);
  }

  get #client(): ApiClient {
    return this.ctx.client;
  }

  /** Reads the feeds and shows them; until then, those of the read before stay. */
  async load(): Promise<void> {
    const signal = this.signal;
    const turn = ++this.#turn;
    const over = () => signal.aborted || turn !== this.#turn;
    try {
      const [feeds, workspaces] = await Promise.all([
        readAll(async (cursor) => {
          const query = { limit: PAGE, ...(cursor ? { cursor } : {}) };
          return (await read(() => this.#client.GET(FEEDS, { params: { query }, signal }))).data;
        }),
        readAll(async (cursor) => {
          const query = { limit: PAGE, ...(cursor ? { cursor } : {}) };
          return (await read(() => this.#client.GET('/v1/workspaces', { params: { query }, signal }))).data;
        }).catch((error: unknown) => {
          if (error instanceof Refused) return []; // the names only: a feed still shows without them
          throw error;
        }),
      ]);
      const resources = await this.#resourceNames(feeds);
      if (over()) return;
      const names = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
      this.#body.replaceChildren();
      if (feeds.length === 0) this.#body.textContent = this.#t('ui.ics.feeds_none');
      this.#status.textContent = '';
      // A row that shows a new address stays as it is: the address is shown only once.
      const shown = new Map(
        [...this.#list.children]
          .filter((row) => row.querySelector('.os-ics-feed-address input') !== null)
          .map((row) => [(row as HTMLElement).dataset.row, row]),
      );
      this.#list.replaceChildren(...feeds.map((feed) => shown.get(feed.id) ?? this.#row(feed, names, resources)));
    } catch (error) {
      if (over() || !(error instanceof Refused)) return;
      const alert = node('p', this.ctx.translator.formatProblem(error.problem));
      alert.setAttribute('role', 'alert');
      this.#body.replaceChildren(alert);
    }
  }

  /** The names of the resources the feeds are limited to, as far as the person may see them. */
  async #resourceNames(feeds: readonly Feed[]): Promise<ReadonlyMap<string, string>> {
    const ids = [...new Set(feeds.flatMap((feed) => feed.resource_ids))];
    const parts = Array.from({ length: Math.ceil(ids.length / IDS) }, (_, at) => ids.slice(at * IDS, (at + 1) * IDS));
    const signal = this.signal;
    const pages = await Promise.all(
      parts.map(async (id) => {
        try {
          const query = { id, limit: IDS };
          return (await read(() => this.#client.GET('/v1/resources', { params: { query }, signal }))).data.items;
        } catch (error) {
          if (error instanceof Refused) return []; // the names only: a feed still shows without them
          throw error;
        }
      }),
    );
    return new Map(pages.flat().map((resource) => [resource.id, resource.name]));
  }

  /** "Only Babbage, Curie": a feed of certain resources, by the first names and how many more; null: of all. */
  #only(feed: Feed, names: ReadonlyMap<string, string>): string | null {
    if (feed.resource_ids.length === 0) return null;
    const known = feed.resource_ids.flatMap((id) => names.get(id) ?? []).slice(0, NAMED);
    if (known.length === 0) return this.#t('ui.ics.feeds_certain');
    const count = feed.resource_ids.length - known.length;
    const params = { names: known.join(', ') };
    return count === 0 ? this.#t('ui.ics.feeds_only', params) : this.#t('ui.ics.feeds_only_more', { ...params, count });
  }

  #row(feed: Feed, names: ReadonlyMap<string, string>, resources: ReadonlyMap<string, string>): HTMLLIElement {
    const row = node('li');
    row.className = 'os-ics-feed';
    row.dataset.row = feed.id;
    const title = node('strong', feed.name);
    title.className = 'os-ics-feed-name';
    const meta = node('p');
    meta.className = 'os-ics-feed-meta';
    const only = this.#only(feed, resources);
    const parts = [
      feed.workspace_ids.length > 0
        ? feed.workspace_ids.map((id) => names.get(id) ?? id).join(', ')
        : this.#t('ui.ics.feeds_every_workspace'), // none named: every workspace the owner may view, at each fetch
      ...(only === null ? [] : [only]),
      this.#t(whose(feed)),
      this.#t(feed.details ? 'ui.ics.feeds_details' : 'ui.ics.feeds_busy'),
      feed.last_fetched_at
        ? this.#t('ui.ics.feeds_fetched', { when: this.#when(feed.last_fetched_at) })
        : this.#t('ui.ics.feeds_never'),
    ];
    // Apart in the text itself: a host that styles nothing still reads them as separate facts.
    parts.forEach((part, index) => {
      if (index > 0) meta.append(' · ');
      meta.append(node('span', part));
    });
    const actions = node('div');
    actions.className = 'os-ics-feed-actions';
    const alert = node('p');
    alert.setAttribute('role', 'alert');
    alert.className = 'os-ics-feed-problem';
    const shown = node('div');
    shown.className = 'os-ics-feed-address';
    row.append(title, meta, actions, alert, shown);

    // The keyboard stays in its place: asking focuses the confirming button; Cancel or a refusal goes back
    // to the button that asked; a new address takes the focus, and a deleted row hands it on.
    type Which = 'rotate' | 'delete';
    const buttons = (focus?: Which) => {
      const rotate = this.#button(this.#t('ui.ics.rotate'), () =>
        ask('rotate', this.#t('ui.ics.rotate_ask'), this.#t('ui.ics.rotate_confirm'), () =>
          this.#rotate(feed, shown, alert),
        ),
      );
      const remove = this.#button(this.#t('ui.ics.delete'), () =>
        ask('delete', this.#t('ui.ics.delete_ask'), this.#t('ui.ics.delete_confirm'), () =>
          this.#delete(feed, row, alert),
        ),
      );
      actions.replaceChildren(rotate, remove);
      if (focus === 'rotate') rotate.focus();
      if (focus === 'delete') remove.focus();
    };
    const ask = (which: Which, question: string, yes: string, act: () => Promise<HTMLElement | null>) => {
      alert.textContent = '';
      const text = node('span', question);
      const confirm = this.#button(yes, async () => {
        const next = await act();
        if (row.isConnected) buttons(next === null ? which : undefined);
        next?.focus();
      });
      actions.replaceChildren(
        text,
        confirm,
        this.#button(this.#t('ui.cancel'), () => buttons(which)),
      );
      confirm.focus();
    };
    buttons();
    return row;
  }

  /** Where the keyboard goes once the row is gone (the next row, else the previous, else the status); null: refused. */
  async #delete(feed: Feed, row: HTMLElement, alert: HTMLElement): Promise<HTMLElement | null> {
    try {
      await read(() =>
        this.#client.DELETE(`${FEEDS}/{feed_id}`, { params: { path: { feed_id: feed.id } }, signal: this.signal }),
      );
    } catch (error) {
      if (error instanceof Refused && !this.signal.aborted)
        alert.textContent = this.ctx.translator.formatProblem(error.problem);
      return null;
    }
    if (this.signal.aborted) return null;
    const neighbour = (row.nextElementSibling ?? row.previousElementSibling) as HTMLElement | null;
    row.remove();
    this.#status.textContent = this.#t('ui.ics.deleted');
    if (this.#list.childElementCount === 0) this.#body.textContent = this.#t('ui.ics.feeds_none');
    return neighbour?.querySelector<HTMLElement>('.os-ics-feed-actions button') ?? this.#status;
  }

  /** Makes a new address and shows it, once; the row's buttons come back. The address field, or null: refused. */
  async #rotate(feed: Feed, shown: HTMLElement, alert: HTMLElement): Promise<HTMLElement | null> {
    const route = `${FEEDS}/${feed.id}/rotate`;
    let address: string;
    try {
      const { data, response } = await read(() =>
        this.#client.POST(`${FEEDS}/{feed_id}/rotate`, { params: { path: { feed_id: feed.id } }, signal: this.signal }),
      );
      address = feedAddress(response, data, route);
    } catch (error) {
      if (error instanceof Refused && !this.signal.aborted)
        alert.textContent = this.ctx.translator.formatProblem(error.problem);
      return null;
    }
    if (this.signal.aborted) return null;
    shown.replaceChildren(...this.#address(address));
    return shown.querySelector('input');
  }

  /** The address, read-only, with "Copy", a link for calendar apps and the note that it's shown once. */
  #address(address: string): HTMLElement[] {
    const note = node('p', this.#t('ui.ics.shown_once'));
    const label = node('label', this.#t('ui.ics.address'));
    const field = node('input');
    field.type = 'text';
    field.readOnly = true;
    field.value = address;
    field.addEventListener('focus', () => field.select(), { signal: this.signal });
    label.append(field);
    const status = node('span');
    status.setAttribute('role', 'status');
    const row = node('p');
    row.append(
      this.#button(this.#t('ui.ics.copy'), async () => {
        try {
          await navigator.clipboard.writeText(field.value);
          status.textContent = this.#t('ui.ics.copied');
        } catch {
          field.focus();
          field.select();
          status.textContent = this.#t('ui.ics.copy_failed');
        }
      }),
    );
    const app = appLink(address);
    if (app !== undefined) {
      const link = node('a', this.#t('ui.ics.open'));
      link.href = app;
      row.append(link);
    }
    row.append(status);
    return [note, label, row];
  }

  #button(text: string, act: () => void | Promise<void>): HTMLButtonElement {
    const button = node('button', text);
    button.type = 'button';
    button.addEventListener(
      'click',
      () => {
        if (this.signal.aborted) return;
        button.disabled = true;
        void Promise.resolve(act()).finally(() => {
          button.disabled = false;
        });
      },
      { signal: this.signal },
    );
    return button;
  }

  #when(instant: string): string {
    const zone = this.ctx.translator.timeZone;
    return new Intl.DateTimeFormat(this.ctx.translator.locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(zone ? { timeZone: zone } : {}),
    }).format(new Date(instant));
  }
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const found = document.createElement(tag);
  if (text !== undefined) found.textContent = text;
  return found;
}
