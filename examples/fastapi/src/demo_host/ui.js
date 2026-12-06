/**
 * The demo's UI plugin (M4 spec §10): the browser half of the demo plugin (plugin.py), for <os-timeline>. The server
 * plugin names this file in `ui_module()`, so the API serves it at /scheduler/v1/plugins/demo/ui.js, and each page
 * loads it with `loadPluginUi` after sign-in (M7 spec §3.1).
 *
 * - A booking's ticket, a field of the plugin's type `demo.ticket`, shows under the booking's name on its bar, and in
 *   its tooltip with the field's label.
 * - "Comments…" in the booking menu lists the booking's comments and adds one, through the plugin's routes.
 * - In <os-booking-form>, a ticket field is a one-line field that upper-cases what's typed, and whose pattern is the
 *   field's own (M5 spec §5.1).
 * - A panel of the tenant's settings says what a ticket looks like (M7 spec §3.2).
 *
 * All of them need the server plugin `demo` (`requires`), so a host without it shows none. Plugins give text, never
 * markup: the element encodes what they return, and the dialog's and panel's nodes are built here with `textContent`.
 * A page loads this module unless its address says `?ui-plugins=off`. It is one self-contained file, served to anyone,
 * so it imports nothing and holds no secrets.
 */

const NAME = 'demo-ui';
/** The server plugin this one goes with: its field type and its comment routes. */
const SERVER = 'demo';
const TICKET = 'demo.ticket';
const COMMENTS = '/v1/plugins/demo/bookings/{booking_id}/comments';
/** As long as a ticket may be, and the pattern of a ticket field without one (src/demo_host/plugin.py). */
const MAX_TICKET = 100;
const DEFAULT_PATTERN = 'A+-9+';
/** What `A` and `9` stand for in a ticket's pattern; a `+` after either means one or more. */
const CLASSES = { A: '[A-Z]', 9: '[0-9]' };
/** As long as the server takes (`CommentIn`). */
const MAX_COMMENT = 2000;

const MESSAGES = {
  en: {
    'demo-ui.comments': 'Comments…',
    'demo-ui.comments.title': 'Comments',
    'demo-ui.comments.none': 'No comments yet.',
    'demo-ui.comments.by': '{author}, {at, date, medium} {at, time, short}',
    'demo-ui.comments.new': 'New comment',
    'demo-ui.comments.add': 'Add',
    'demo-ui.comments.close': 'Close',
    'demo-ui.comments.added': 'Comment added.',
    'demo-ui.settings.title': 'Tickets',
    'demo-ui.settings.text': 'A ticket field takes tickets such as {example}; each field may set its own pattern.',
  },
  de: {
    'demo-ui.comments': 'Kommentare…',
    'demo-ui.comments.title': 'Kommentare',
    'demo-ui.comments.none': 'Noch keine Kommentare.',
    'demo-ui.comments.by': '{author}, {at, date, medium} {at, time, short}',
    'demo-ui.comments.new': 'Neuer Kommentar',
    'demo-ui.comments.add': 'Hinzufügen',
    'demo-ui.comments.close': 'Schließen',
    'demo-ui.comments.added': 'Kommentar hinzugefügt.',
    'demo-ui.settings.title': 'Tickets',
    'demo-ui.settings.text': 'Ein Ticketfeld nimmt Tickets wie {example}; jedes Feld kann sein eigenes Muster haben.',
  },
};

export default {
  name: NAME,
  register(registry) {
    for (const [locale, entries] of Object.entries(MESSAGES)) {
      registry.add('messages', { id: `${NAME}.${locale}`, plugin: NAME, locale, entries });
    }
    registry.add('barText', {
      id: `${NAME}.ticket`,
      plugin: NAME,
      requires: SERVER,
      render: (ctx) =>
        tickets(ctx)
          .map(([, ticket]) => ticket)
          .join(', ') || null,
    });
    registry.add('tooltipLines', { id: `${NAME}.ticket`, plugin: NAME, requires: SERVER, render: tickets });
    registry.add('bookingActions', {
      id: `${NAME}.comments`,
      plugin: NAME,
      requires: SERVER,
      label: 'demo-ui.comments',
      run: showComments,
    });
    registry.add('fieldEditors', {
      id: `${NAME}.ticket-editor`,
      plugin: NAME,
      requires: SERVER,
      type: TICKET,
      create: ticketEditor,
    });
    registry.add('settingsPanels', {
      id: `${NAME}.tickets`,
      plugin: NAME,
      requires: SERVER,
      scope: 'tenant',
      title: 'demo-ui.settings.title',
      mount: ticketSettings,
    });
  },
};

/** The tenant's settings panel: what a ticket looks like. Nothing to clean up: the host empties the element. */
function ticketSettings(target, context) {
  const text = element('p', context.translator.t('demo-ui.settings.text', { example: example(DEFAULT_PATTERN) }));
  text.className = 'demo-ui-settings';
  target.append(text);
}

/**
 * A ticket field's editor: a one-line field that upper-cases what's typed. Its pattern is the field's own setting, so
 * the browser marks a ticket the server would refuse, and its placeholder is an example: `A+-9+` shows "ABC-123".
 */
function ticketEditor(field, context) {
  const pattern = typeof field.settings?.pattern === 'string' ? field.settings.pattern : DEFAULT_PATTERN;
  const input = element('input');
  input.type = 'text';
  input.maxLength = MAX_TICKET;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.pattern = patternSource(pattern);
  input.placeholder = example(pattern);
  input.disabled = context.readOnly;
  // Added before the form's listener, so the form reads the upper-cased value.
  input.addEventListener('input', () => {
    const upper = input.value.toUpperCase();
    if (upper === input.value) return;
    const { selectionStart, selectionEnd } = input;
    input.value = upper;
    input.setSelectionRange(selectionStart, selectionEnd);
  });
  return {
    element: input,
    get value() {
      return input.value === '' ? null : input.value;
    },
    set value(value) {
      input.value = typeof value === 'string' ? value : '';
    },
    focus: () => input.focus(),
    onChange: (listener) => input.addEventListener('input', listener),
  };
}

/** A ticket pattern as the input's `pattern`: `A+-9+` is `[A-Z]+-[0-9]+`; any other character stands for itself. */
function patternSource(pattern) {
  return [...pattern]
    .map((char) => (char === '+' ? '+' : (CLASSES[char] ?? char.replace(/[\^$\\.*+?()[\]{}|/]/g, '\\$&'))))
    .join('');
}

/** A ticket the pattern describes, for the placeholder: `A+-9+` gives "ABC-123". */
function example(pattern) {
  let text = '';
  for (let at = 0; at < pattern.length; at += 1) {
    const char = pattern[at];
    const run = pattern[at + 1] === '+';
    if (char === 'A') text += run ? 'ABC' : 'A';
    else if (char === '9') text += run ? '123' : '1';
    else text += char;
    if (run) at += 1;
  }
  return text;
}

/** [the field's label, the ticket] for each field of the booking's type that is a ticket and has one. */
function tickets(ctx) {
  const fields = ctx.booking.fields ?? {};
  return (ctx.type?.field_defs ?? [])
    .filter((field) => field.type === TICKET && typeof fields[field.key] === 'string' && fields[field.key] !== '')
    .map((field) => [field.label, fields[field.key]]);
}

/** The booking's comments, oldest first, and a box for a new one; "Add" posts it. */
async function showComments(ctx) {
  const where = { params: { path: { booking_id: ctx.booking.id } } };
  const listed = await ctx.client.GET(COMMENTS, where);
  if (!listed.response.ok) return refused(ctx, listed.error);
  const box = element('textarea');
  box.maxLength = MAX_COMMENT;
  box.rows = 3;
  const field = element('label');
  field.append(element('span', ctx.t('demo-ui.comments.new')), box);
  const answer = await ctx.dialog({
    title: ctx.t('demo-ui.comments.title'),
    body: [listed.data.length === 0 ? ctx.t('demo-ui.comments.none') : commentList(ctx, listed.data), field],
    actions: [
      { id: 'close', text: ctx.t('demo-ui.comments.close') },
      { id: 'add', text: ctx.t('demo-ui.comments.add'), primary: true },
    ],
  });
  const text = box.value.trim();
  if (answer !== 'add' || text === '') return;
  const added = await ctx.client.POST(COMMENTS, { ...where, body: { text } });
  if (!added.response.ok) return refused(ctx, added.error);
  ctx.toast(ctx.t('demo-ui.comments.added'));
}

function commentList(ctx, comments) {
  const list = element('ul');
  for (const comment of comments) {
    const text = element('div', comment.text);
    text.style.whiteSpace = 'pre-wrap'; // keeps the comment's line breaks
    const item = element('li');
    item.append(
      element('small', ctx.t('demo-ui.comments.by', { author: comment.author, at: comment.created_at })),
      text,
    );
    list.append(item);
  }
  return list;
}

/** The server's reason, in the user's language. An answer that isn't a problem fails the action: the element says so. */
function refused(ctx, problem) {
  if (typeof problem !== 'object' || problem === null) throw new Error('the server answered without a problem');
  ctx.toast(ctx.translator.formatProblem(problem), 'error');
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
