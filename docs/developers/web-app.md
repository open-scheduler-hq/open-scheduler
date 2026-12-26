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
| `ui/` | The shared parts: `Page`, `Form`, `Field`, `SelectField`, `DayField`, `Dialog`, `ConfirmButton`, `ListTable`, `Notice`, `Loaded`, `Empty` and others |
| `shell/` | The header, the side menu, the phone's bar, and `icons.tsx`, the icons a product's pages can name |
| `styles/plugins.css` | The look of a plugin's own controls, which it draws into the page without knowing the app's parts |

## Rules

- **Use the shared parts.** A page draws no `<button>`, `<input>`, `<select>`, `<textarea>`, `<table>`, `<dialog>` or
  `<details>` of the browser's; only `src/ui` does. If two pages need something new, it goes into `src/ui`.
- **A word that says what something is, or how it stands, is a `Tag`** (`src/ui/tag.tsx`): grey, or in a tone where it's
  good, needs a look or has failed, or `primary` where it should stand out, such as today; `strong` only for what
  someone must act on now, such as an overdue loan. A booking's status is a `StatusChip`, which is one. MUI's `Chip`
  itself is for what can be pressed or taken away, holds a picture, or counts.
- **Take values from the theme**, such as `text.secondary` or `divider`. A color written into a page is wrong in the
  other mode.
- **A new look for an element** (`<os-timeline>` and the others) starts as an optional `--os-*` property in
  `js/elements`, in the table of [Themes](../getting-started.md#themes), and the app sets it in `theme/elements.css`. A
  page that doesn't set it sees no change.
- **Pages of admins and of those who run a product load when they are first opened**: export yours from its area's file,
  `admin/areas/…` or the product's `manage.ts`, not from the app's first script.
- The server's security policy stays as it is: no inline script, and nothing loaded from another server.

## What checks it

| Check | What it refuses | Runs with |
|---|---|---|
| `js/app-web/test/no-bare-controls.test.ts` | A control of the browser's outside `src/ui` | `just test` |
| `js/app-web/test/small-labels.test.tsx` | A `Chip` in a file that isn't on the test's short list, with the reason why it's no `Tag` | `just test` |
| `js/app-web/test/theme.test.tsx`, `elements-css.test.ts` | Text and edges that are too faint, in light or dark; a property the guide doesn't name | `just test` |
| `js/app-web/check-size.ts` | A first page of more than 560 KB, compressed | `just app-web`, at the end of the build |
| `js/e2e/tests-app/every-page.spec.ts` | On every page, in light and dark, on a desktop and 320 px wide: faint text, a control without a name, a page wider than the screen, Tab in the wrong order | `just e2e-app` |

A new page needs an entry in `every-page.spec.ts`: its list is held against the app's routes and the products' pages, so
the test fails until the page is in it.
