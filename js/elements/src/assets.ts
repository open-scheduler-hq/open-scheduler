/**
 * Bryntum's CSS and icon font, bundled so the element never loads anything from another host (docs/bryntum.md).
 */
import iconFontUrl from '@bryntum/core-community/fontawesome/webfonts/fa-solid-900.woff2?url';
import structural from '@bryntum/scheduler-community/scheduler.css?inline';
import theme from '@bryntum/scheduler-community/svalbard-light.css?inline';
import own from './styles.css?inline';

const ICON_FAMILY = 'Font Awesome 6 Free';

let sheet: CSSStyleSheet | undefined;

/** One parsed stylesheet, adopted by the shadow root of every `<os-timeline>` on the page. */
export function styleSheet(): CSSStyleSheet {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(`${structural}\n${theme}\n${own}`);
  }
  return sheet;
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
