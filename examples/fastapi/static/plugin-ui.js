/**
 * The demo's UI plugin (M4 spec §10): the browser half of the demo plugin (src/demo_host/plugin.py), for <os-timeline>.
 *
 * - A booking's ticket, a field of the plugin's type `demo.ticket`, shows under the booking's name on its bar, and in
 *   its tooltip with the field's label.
 * - "Comments…" in the booking menu lists the booking's comments and adds one, through the plugin's routes.
 *
 * Both need the server plugin `demo` (`requires`), so a host without it shows neither. Plugins give text, never markup:
 * the element encodes what they return, and the dialog's nodes are built here with `textContent`. The page
 * (index.html) loads this file unless its address says `?ui-plugins=off`.
 */
import { defaultRegistry } from '/elements/os-elements.js';

const NAME = 'demo-ui';
/** The server plugin this one goes with: its field type and its comment routes. */
const SERVER = 'demo';
const TICKET = 'demo.ticket';
const COMMENTS = '/v1/plugins/demo/bookings/{booking_id}/comments';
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
  },
};

defaultRegistry.use({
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
  },
});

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
