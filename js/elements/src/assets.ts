/**
 * Bryntum's CSS and icon font, bundled so the element never loads anything from another host (docs/bryntum.md).
 * An element adopts Bryntum's structure, its theme (`theme.ts`) and our own rules, in that order; each sheet is
 * parsed once per page and shared by every element that shows it.
 */
import iconFontUrl from '@bryntum/core-community/fontawesome/webfonts/fa-solid-900.woff2?url';
import structural from '@bryntum/scheduler-community/scheduler.css?inline';
import own from './styles.css?inline';
import { type Theme, themeSheet } from './theme';

const ICON_FAMILY = 'Font Awesome 6 Free';

const parsed = new Map<string, CSSStyleSheet>();

/** `text` parsed once per page, under `key`. */
export function sharedSheet(key: string, text: string): CSSStyleSheet {
  let sheet = parsed.get(key);
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    parsed.set(key, sheet);
  }
  return sheet;
}

/** Bryntum's structure: layout without colors. */
export function structureSheet(): CSSStyleSheet {
  return sharedSheet('structure', structural);
}

/** Our own rules, with their light and dark colors (`styles.css`). */
export function ownSheet(): CSSStyleSheet {
  return sharedSheet('own', own);
}

/** What `<os-timeline>` and `<os-list>` adopt for `theme`. */
export function viewSheets(theme: Theme): CSSStyleSheet[] {
  return [structureSheet(), themeSheet(theme), ownSheet()];
}

/**
 * Bryntum's icons are Font Awesome 6 Free, solid (weight 900). Browsers ignore `@font-face` inside a shadow root, so
 * the face is added to the document, unless the page already has it.
 */
export function ensureIconFont(document: Document): void {
  for (const face of document.fonts) {
    if (face.family.replace(/["']/g, '') === ICON_FAMILY && face.weight === '900') return;
  }
  const face = new FontFace(ICON_FAMILY, `url("${iconFontUrl}") format("woff2")`, {
    weight: '900',
    style: 'normal',
    display: 'block',
  });
  document.fonts.add(face);
  face.load().catch(() => {
    // Without the font only the icons are missing; everything else works.
  });
}
