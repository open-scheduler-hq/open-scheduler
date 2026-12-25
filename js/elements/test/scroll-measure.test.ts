// @vitest-environment happy-dom
/** Bryntum's element for measuring scrollbars, far above the page: no stop on the way through the page with Tab. */
import { expect, it, vi } from 'vitest';

it('takes Bryntum’s scroller out of the way of Tab, and leaves the width it measures', async () => {
  // Bryntum asks whether there is a finger as it loads.
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {} }));
  const { DomHelper } = await import('@bryntum/core-community');
  const { skipScrollMeasure } = await import('../src/scroll-measure');
  skipScrollMeasure(document);
  const scroller = document.querySelector('.b-scrollbar-measure-element');
  expect(scroller?.getAttribute('tabindex')).toBe('-1');
  // The same one from here on, whoever asks for the width.
  void DomHelper.scrollBarWidth;
  expect(document.querySelectorAll('.b-scrollbar-measure-element')).toHaveLength(1);
});
