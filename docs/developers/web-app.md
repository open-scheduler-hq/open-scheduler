# The web app's look

For someone who changes the web app (`js/app-web`): where its look comes from, and what checks it. The design behind it
is in [M11's spec](../specs/2026-12-24-m11-look.md). How to run the app while you work on it is in
[CONTRIBUTING.md](../../CONTRIBUTING.md) and in [self-hosting](../self-hosting.md#the-web-app).

The app is built with React and [MUI](https://mui.com/material-ui/), only MUI's MIT-licensed packages
(`@mui/material`, `@mui/icons-material`, `@mui/x-date-pickers`). **MUI stays in `js/app-web`.** `core`, `elements` and
`react` go into other people's pages, so they never depend on it.

## Where things are

| Path in `js/app-web/src` | What it holds |
|---|---|
| `theme/theme.ts` | The look's values: colors in light and dark, type, corners, the height of controls, and how MUI's parts use them |
| `theme/elements.css` | The same values for the timeline, the calendar, the list and the booking form, as the `--os-*` properties the elements [document](../getting-started.md#themes) |
| `theme/mode.ts` | Light, Dark or Auto. `public/scheme.js` sets it before the page is first drawn |
| `ui/` | The shared parts: `Page`, `Form`, `Field`, `SelectField`, `DayField`, `Dialog`, `FormDialog`, `ConfirmButton`, `ListTable`, `Notice`, `Loaded`, `Empty` and others |
| `shell/` | The header, the side menu, the phone's bar, and `icons.tsx`, the icons a product's pages can name |
| `styles/plugins.css` | The look of a plugin's own controls, which it draws into the page without knowing the app's parts |
| `plugins/dialog.tsx` | A plugin's dialog, for a page that runs a plugin's toolbar action itself: the app's `Dialog` with what the plugin puts in it |

## Rules

- **Use the shared parts.** A page draws no `<button>`, `<input>`, `<select>`, `<textarea>`, `<table>`, `<dialog>` or
  `<details>` of the browser's; only `src/ui` does. If two pages need something new, it goes into `src/ui`.
- **A word that says what something is, or how it stands, is a `Tag`** (`src/ui/tag.tsx`): grey, or in a tone where it's
  good, needs a look or has failed, or `primary` where it should stand out, such as today; `strong` only for what
  someone must act on now, such as an overdue loan. A booking's status is a `StatusChip`, which is one. MUI's `Chip`
  itself is for what can be pressed or taken away, holds a picture, or counts.
- **Adding and editing one thing happens in a dialog over its list**, never on another page: see below.
- **Take values from the theme**, such as `text.secondary` or `divider`. A color written into a page is wrong in the
  other mode.
- **A new look for an element** (`<os-timeline>` and the others) starts as an optional `--os-*` property in
  `js/elements`, in the table of [Themes](../getting-started.md#themes), and the app sets it in `theme/elements.css`. A
  page that doesn't set it sees no change.
- **Pages of admins and of those who run a product load when they are first opened**: export yours from its area's file,
  `admin/areas/…` or the product's `manage.ts`, not from the app's first script.
- The server's security policy stays as it is: no inline script, and nothing loaded from another server.

## A page with a timeline or a calendar

Such a page is a `<Page plan>` (`src/ui/plan-page.tsx`): the plan gets the window, and what else is there takes as
little of its height as it can.

```tsx
<Page plan title={props.title} subtitle={t('app.planning.schedule.hint')} actions={<AddButton …/>}>
  <At place="tools">
    <SelectField name="client" label={t('app.planning.shared.client')} … />
  </At>
  {refusal && <Notice kind="error">{refusal}</Notice>}
  <Plan>
    <Timeline … />
  </Plan>
</Page>
```

- **One line over the plan:** the title, the tools, the hint (`subtitle`, or `Hint` among the tools) in what room is
  left, and the buttons. In a window under 1200 px the tools have a line of their own under the two, on a phone as many
  as they need. They come after the buttons in the document too then, so Tab goes the way one reads.
- **`At`** puts something there from anywhere in the page: `tools` beside the title, `actions` among the buttons,
  `below` under the plan (the open roles). A page often knows its filters only once it has read what it's about.
- **`Plan`** takes the height that is left, down to the window's end, whatever stands above it. No page works out a
  height of its own. A bar of the page's own goes into `bar`.
- **The bar** (`src/ui/plan-bar.tsx`) looks like the timeline's own toolbar, with the same things in the same places:
  `Moves` (Today, Back, Forward), the name of the period, then what else the page has. All of a page's buttons but the
  main one share that line (a Gantt plan), pictures as `BarIcon`. `gantt-layout.spec.ts` compares it with Leave's.
- **A page under another one** says so with `back`: an arrow before the title, which takes no line of its own.
- **Nothing alone on a line:** a plugin's single button for a toolbar goes among the page's buttons (Subscribe, on
  Rooms). A list that may be long is measured (`Strips` of the Team calendar): with no room for all of it in the line,
  it's a button that opens a dialog with everyone.
- `plan-room.spec.ts` measures it in every browser: how far down the plan begins, that it ends where the window does,
  and that the page itself doesn't scroll.

## A form over its list

What adds or edits one thing is a `FormDialog` (`src/ui/form-dialog.tsx`) over the page it belongs to. The page under it
stays drawn, so it keeps its scroll position, its search and what is folded.

```tsx
const webhooks = useApi(read, [client]);
const dialog = useRouteDialog('webhook'); // …/webhooks/new, …/webhooks/<id>
const focusRow = useFocusRow(webhooks.data, statusLine);

<Button component={Link} {...dialog.link('new')}>{t('app.webhooks.new')}</Button>
<Loaded {...webhooks} kept={webhooks.data !== undefined}>…</Loaded>
{dialog.value === 'new' && (
  <FormDialog
    title={t('app.webhooks.new')}
    submit={t('app.save')}
    onClose={dialog.close}
    onSubmit={async (data) => {
      const made = await unwrap(client.POST('/v1/webhooks', { body: bodyOf(data) }));
      setSaid(t('app.admin.saved'));
      webhooks.reload();
      focusRow(made.id);
    }}
  >
    <Field name="url" label={t('app.webhooks.url')} required />
  </FormDialog>
)}
```

- **The dialog does the rest:** it closes when `onSubmit` is done, shows a refusal at its field, keeps "Cancel" and the
  saving button in view, and asks before it drops what was entered: on Escape, its close button, "Cancel", a link in it
  and the browser's Back.
- **The address** comes from `src/routing/dialog-address.ts`: `useQueryDialog('item')` for `?item=…`, `useRouteDialog`
  for the last part of a path. For the second, the list and its form are one route, `webhooks/:webhook?`. Opened from
  the list, closing goes one step back; opened by itself, the address becomes the list's. Where the entries have routes
  of their own and only "New …" is a dialog, the list's route is `workspaces/new?`, with `useNewDialog()`. A form that
  had no address gets none: the page holds it in its state.
- **The list under it stays while it is read again**: `kept` on its `Loaded`. `useFocusRow` then moves the focus to the
  row that was edited or added (`data-row`, as `AdminList` marks its rows), or to the status line when the list doesn't
  show it.
- **What the form must read first** goes into `reading`, so the dialog is there at once and can be closed.
- **Width:** `sm` as it is; `maxWidth="md"` for a long form, with `FormColumns` and `FormPart` for its two columns.
- **A second way to act** ("Remove", a link to the page of what it edits) goes into `more`: it stands in the foot too, at
  the other end from the saving button. A `ConfirmButton` there asks in the place of all the buttons, as "Discard your
  changes?" does. A link asks before it leads away with something entered; a button that puts something else in the
  dialog's place does so through `useDialogLeave()`.
- **Where there can be no form yet** (nobody to choose, no project), `instead` says why, with its own buttons.
- **While there is nothing to send** (the AI is still writing), `submit` is `null`: the foot has only "Close", and
  closing asks nothing.
- **A form that begins with a choice** of quite different fields stays one `FormDialog`, or the choice would lose the
  focus. "New workspace" does it: what is chosen draws its fields and hands the foot's button over
  (`src/admin/start-form.ts`), and the choice stands beside the fields, so it stays under the pointer.
- **An editor whose value isn't sent with the form** (a list held in a state) calls `useFormState().edited()`, or a
  change in it goes without the question. `CustomFields` does.
- **No dialog over a dialog**, but for something small that is needed to go on, such as a new category while adding an
  item. It stands beside the first one, not in its children.
- **What stays a page:** something that shows much more than its form, where "Edit" opens the dialog; a page that is
  itself one form, such as the profile; steps with a preview, such as an import.
- **A link in a page's own forms** that sends the reader elsewhere ("Make one under Groups" on a category's settings)
  asks as well while something in them isn't saved: `KeepsUnsaved` (`src/ui/keeps-unsaved.tsx`) stands around the
  forms, and the link takes `onClick={useUnsaved()?.followed}`.
- **Titles and texts:** "New item" when adding, "Edit Laptop" when editing (`app.editNamed`), "Cancel" (`app.cancel`).
  An address that names something gone says so in the dialog (`gone`).

## A booking's details over any page

What a booking or a series is opens over whichever page of the organization shows it: `src/pages/details-over.tsx`,
drawn once beside the page. A page only links to it, and hears when something was done there.

```tsx
const details = useBookingDialog(); // ?booking=<id>; useSeriesDialog() for ?series=<id>
useBookingChanged((booking) => (booking ? list.replace(booking) : list.reload()));

<RowText title={title} link={details.link(booking.id)}>…</RowText>
```

- **The page under it stays as it is.** Show the changed booking in its row, or read the list again and keep it until
  the answer is there (`again()` of `usePaged`, `kept` of `Loaded`): a list that begins anew loses its place, and the
  link the focus goes back to.
- **A page that writes its own query** (its view, its filters) does it with `usePageQuery()` instead of
  `useSearchParams()`: details that stand over it stay, closing them still goes back, and what was written meanwhile
  stays too.
- **The booking's own page stays** (`/o/:org/bookings/:id`), for emails and links from outside. Both draw the same facts
  and buttons, `BookingDetails`, in a frame of their own (`src/reads/details.tsx`).
- **Its buttons stand in the foot**, those of several parts in one row (`JoinedActions`). A form that one of them opens
  takes the dialog's place, and gives it back when it closes.
- **An item, a room or a person** opens the same way (`?resource=<id>`): link to it with `useResourceLink()`. A
  booking's details opened from there stand over it. Its own page (`/o/:org/r/:resource`) is what QR codes open.
- **The details of something else** go into a `DetailsDialog` (`src/ui/details-dialog.tsx`), with a `useQueryDialog`
  and its part of the address (`address={['booking', id]}`): Back counts on it, also where two of them stand over each
  other after a reload. Text typed in one is lost where that part is no longer in the next address: then the dialog on
  top asks, also for those under it.

## A product whose data is its own: Gantt plans

Gantt plans (`src/products/gantt`) shows records that aren't bookings, so the timeline's reading and live updates don't
serve it. What it does instead:

- **The chart is `<Gantt>`** of `@open-scheduler/react/gantt`, which takes tasks and links and reports what the hand did.
  `chart-data.ts` turns a plan into its data and a gesture into an operation; it needs no browser.
- **One store for a plan** (`plan-store.ts`, used through `use-plan.ts`) sends changes one after another, sends one again
  with the same id when no answer came, and reads what others changed.
- **What of a plan shows** is worked out in the page, without the server: `rows.ts` filters, sorts and groups (5,000 tasks
  in under 50 ms), `chosen-view.ts` holds the view and what the reader changed in it, and the chart only gets the rows.
- **Pasted text** is read by `paste-read.ts` and turned into one change by `paste-make.ts`. Both are plain functions.
- **Words of the plan's own:** a text that speaks of a task, a group or a milestone takes the plan's word (`{task}`,
  `{tasks}` and so on, filled in by `words.ts`). A test fails where a new text names one itself.
- **Live updates** come from the workspace's stream: `follow()` of `src/reads/live.ts` gives `onPlugin` the plugin's
  event, and the store asks for the changes since its revision. Without a stream it asks every 30 seconds.
- The tables, rights and routes are the plugin's: [Writing a product plugin](products.md#a-fourth-example-gantt-plans).

## What comes later

The first page is the sign-in, the frame and what they stand on. Everything else comes as a script of its own when it's
needed, so a new page must not find its way back into the first one:

- **A page** belongs to an area: one file that exports its pages (`src/products/leave/everyone.ts`, `src/pages/shared.ts`,
  `src/settings/area.ts`), fetched as a whole. The router gets the page from `pagesOf()` (`src/routing/on-demand.tsx`).
  It shows the loading page meanwhile, and "Try again" when the script can't be fetched. Import a page from the
  `pages.ts` beside its area, never from the file it is written in: that one line brings the whole page along.
- **A dialog that opens by an address** (a booking's or an item's details) stands at once, with its title, and is filled
  when its script is here (`src/pages/details-over.tsx`). The first press counts, and the focus is in it from the start.
- **What is needed next comes ahead** (`src/products/ahead.ts`): the product an address leads to while the organization
  is still read, then the details and the pages of the products the person sees, once the browser has nothing to do.
- **After an update of the server** a tab may ask for a script that is gone. "Try again" loads the app anew then, at the
  same address; the app never does that by itself.
- **The texts of a language are one script**, all of them: a page never waits for its words.

## What checks it

| Check | What it refuses | Runs with |
|---|---|---|
| `js/app-web/test/no-bare-controls.test.ts` | A control of the browser's outside `src/ui` | `just test` |
| `js/app-web/test/small-labels.test.tsx` | A `Chip` in a file that isn't on the test's short list, with the reason why it's no `Tag` | `just test` |
| `js/app-web/test/theme.test.tsx`, `elements-css.test.ts` | Text and edges that are too faint, in light or dark; a property the guide doesn't name | `just test` |
| `js/app-web/check-size.ts` | A first page of more than 1,240 KB of script, texts included (about 375 KB compressed) | `just app-web`, at the end of the build |
| `js/e2e/tests-app/dialogs.spec.ts` | Back dropping what was entered in a dialog without asking, in Chromium, WebKit and Firefox | `just e2e-app` |
| `js/e2e/tests-app/details.spec.ts` | A list that lost its place under a booking's or an item's details, or a booking's buttons out of view, on a desktop and on phones | `just e2e-app` |
| `js/e2e/tests-app/plan-room.spec.ts` | A timeline or a calendar that begins further down or ends before the window does, a page that scrolls beside it, somebody in "Off today" cut off | `just e2e-app` |
| `js/e2e/tests-app/every-page.spec.ts` | On every page, in light and dark, on a desktop and 320 px wide: faint text, a control without a name, a page wider than the screen, Tab in the wrong order | `just e2e-app` |

A new page needs an entry in `every-page.spec.ts`: its list is held against the app's routes and the products' pages, so
the test fails until the page is in it.
