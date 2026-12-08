/**
 * The built-in UI plugin of the `ics` server plugin (M4 spec §12.7): "Subscribe" in the toolbar makes a calendar feed
 * of the workspace and shows its address, once, with a copy button and a link that calendar apps open. A host that
 * wants another button adds its own toolbar action with the id `ics.subscribe`, which takes this one's place. It also
 * adds the user's settings panel `ics.feeds` (M7 part F), which lists, rotates and deletes the user's feeds.
 */
import {
  networkProblem,
  type Problem,
  problemFromResponse,
  type UiPlugin,
  type ViewContext,
} from '@open-scheduler/core';
import { appLink, FEEDS, feedAddress } from './ics-address';
import { icsFeedsPanel } from './ics-feeds-panel';

const NAME = 'ics-ui';
/** As long as a feed's name may be (the server's `FeedName`). */
const MAX_NAME = 200;

export const icsUi: UiPlugin = {
  name: NAME,
  register(registry) {
    registry.add('toolbarActions', {
      id: 'ics.subscribe',
      plugin: NAME,
      requires: 'ics',
      label: 'ui.ics.subscribe',
      run: subscribe,
    });
    registry.add('settingsPanels', icsFeedsPanel);
  },
};

/**
 * Asks for the feed's name (by default the workspace's), "Only my bookings" (on) and "Show details" (off: busy/free),
 * makes the feed of this workspace in the view's language, and shows its address. A refusal or a failed request is
 * told in a toast; Cancel makes nothing.
 */
async function subscribe(ctx: ViewContext): Promise<void> {
  const fallback = ctx.workspace?.name || ctx.t('ui.ics.default_name');
  const name = textField(fallback);
  name.maxLength = MAX_NAME;
  const mine = checkbox(true);
  const details = checkbox(false);
  const answer = await ctx.dialog({
    title: ctx.t('ui.ics.title'),
    body: [
      ctx.t('ui.ics.intro'),
      labelled(ctx.t('ui.name'), name),
      labelled(ctx.t('ui.ics.mine'), mine),
      labelled(ctx.t('ui.ics.details'), details),
    ],
    actions: [
      { id: 'cancel', text: ctx.t('ui.cancel') },
      { id: 'create', text: ctx.t('ui.ics.create'), primary: true },
    ],
  });
  if (answer !== 'create') return;
  const address = await makeFeed(ctx, name.value.trim() || fallback, mine.checked, details.checked);
  if (typeof address !== 'string') {
    ctx.toast(ctx.translator.formatProblem(address), 'error');
    return;
  }
  await showAddress(ctx, address);
}

/** The new feed's address, or why there is none. */
async function makeFeed(ctx: ViewContext, name: string, mine: boolean, details: boolean): Promise<string | Problem> {
  try {
    const answer = await ctx.client.POST(FEEDS, {
      body: { name, workspace_ids: [ctx.workspaceId], mine, details, locale: ctx.translator.locale },
    });
    return answer.data === undefined
      ? problemFromResponse(answer.response, answer.error)
      : feedAddress(answer.response, answer.data);
  } catch (error) {
    return networkProblem(error);
  }
}

/** The address, read-only and selected on focus, with "Copy", a link for calendar apps, and the note it's shown once. */
async function showAddress(ctx: ViewContext, address: string): Promise<void> {
  const field = textField(address);
  field.readOnly = true;
  field.addEventListener('focus', () => field.select());
  const status = element('span');
  status.setAttribute('role', 'status');
  const copy = element('button', ctx.t('ui.ics.copy'));
  copy.type = 'button';
  copy.addEventListener('click', () => void copyAddress(ctx, field, status));
  const row = element('p');
  row.className = 'os-dialog-row';
  row.append(copy);
  const app = appLink(address);
  if (app !== undefined) {
    const link = element('a', ctx.t('ui.ics.open'));
    link.href = app;
    row.append(link);
  }
  row.append(status);
  await ctx.dialog({
    title: ctx.t('ui.ics.created_title'),
    body: [ctx.t('ui.ics.shown_once'), labelled(ctx.t('ui.ics.address'), field), row],
    actions: [{ id: 'close', text: ctx.t('ui.close'), primary: true }],
  });
}

/** Copies the address; where the clipboard can't be used (a page on plain `http`), selects it for copying by hand. */
async function copyAddress(ctx: ViewContext, field: HTMLInputElement, status: HTMLElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(field.value);
    status.textContent = ctx.t('ui.ics.copied');
  } catch {
    field.focus();
    field.select();
    status.textContent = ctx.t('ui.ics.copy_failed');
  }
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function textField(value: string): HTMLInputElement {
  const input = element('input');
  input.type = 'text';
  input.value = value;
  input.autocomplete = 'off';
  return input;
}

function checkbox(checked: boolean): HTMLInputElement {
  const input = element('input');
  input.type = 'checkbox';
  input.checked = checked;
  return input;
}

/** A field with its label, in a paragraph of its own: a text field under its label, a checkbox before it. */
function labelled(text: string, input: HTMLInputElement): HTMLParagraphElement {
  const label = element('label');
  if (input.type === 'checkbox') label.append(input, ` ${text}`);
  else label.append(text, input);
  const paragraph = element('p');
  paragraph.append(label);
  return paragraph;
}
