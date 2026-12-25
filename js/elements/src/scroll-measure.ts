/**
 * Bryntum finds out how wide a scrollbar is with a small scroller far above the page, one per page and kept for good.
 * Chromium lets Tab stop at whatever scrolls, so that arrow keys can scroll it: on the way through a page the focus was
 * gone for a stop. Asked for the width, Bryntum makes the scroller; then Tab passes it by.
 */
import { DomHelper } from '@bryntum/core-community';

export function skipScrollMeasure(document: Document): void {
  void DomHelper.scrollBarWidth;
  document.querySelector('.b-scrollbar-measure-element')?.setAttribute('tabindex', '-1');
}
