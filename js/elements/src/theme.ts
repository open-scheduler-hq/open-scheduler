/**
 * The elements' themes (M5 spec §16.3). `light` and `dark` are Bryntum's Svalbard files with fixed colors; `auto` is
 * `svalbard.css`, whose `light-dark()` pairs follow the system through our `:host { color-scheme }` (docs/bryntum.md).
 * The three files come bundled as text (about 23 KB), and each is parsed once per page, when an element first shows it.
 */
import auto from '@bryntum/scheduler-community/svalbard.css?inline';
import dark from '@bryntum/scheduler-community/svalbard-dark.css?inline';
import light from '@bryntum/scheduler-community/svalbard-light.css?inline';

export type Theme = 'light' | 'dark' | 'auto';

const TEXTS: Record<Theme, string> = { light, dark, auto };
const sheets = new Map<Theme, CSSStyleSheet>();

/** `light`, `dark` or `auto` in any case; anything else, or nothing, is `light`. */
export function parseTheme(value: string | null): Theme {
  const theme = value?.trim().toLowerCase();
  return theme === 'dark' || theme === 'auto' ? theme : 'light';
}

/** The theme's stylesheet, shared by every element on the page that shows it. */
export function themeSheet(theme: Theme): CSSStyleSheet {
  let sheet = sheets.get(theme);
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(TEXTS[theme]);
    sheets.set(theme, sheet);
  }
  return sheet;
}

/**
 * Shows `theme` in an element's shadow root: adopts `sheets`, and hands the theme to the forms open in it (a view's
 * sheet), so they change with their view.
 */
export function showTheme(root: ShadowRoot, sheets: CSSStyleSheet[], theme: Theme): void {
  root.adoptedStyleSheets = sheets;
  for (const form of root.querySelectorAll('os-booking-form')) form.setAttribute('theme', theme);
}
