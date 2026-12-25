/**
 * What the page gives a screen reader to read out by itself: each text that comes into a live region (`role="status"`,
 * `role="alert"`, `aria-live`), and whether it can be heard. It can't while something hides the region or the text (a
 * dialog or a menu hides the page behind it, until its fade is over), and a region that comes with its text, or is
 * given back with it, isn't always read out either: it must have been there for a moment.
 */
import type { Page } from '@playwright/test';

export interface Given {
  text: string;
  role: string;
  /** What hid it as it came in, in a word; null when nothing did. */
  hidden: string | null;
  /** How long its region could be heard before the text came, in milliseconds. */
  ready: number;
  /** Whether the focus came to the region while it could be heard, with its text: that reads it too. */
  focused: boolean;
}

declare global {
  interface Window {
    __osGiven: Given[];
  }
}

/** Has every page of `page` write down what it gives, from its beginning on. */
export async function listening(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const REGION = '[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]';
    const given: Given[] = [];
    window.__osGiven = given;
    /** Since when each region can be heard. */
    const since = new WeakMap<Element, number>();
    const COVER = '[aria-hidden="true"], [inert]';
    /** What came last into each region. */
    const last = new WeakMap<Element, Given>();
    const hides = (name: string, value: string | null) => (name === 'inert' ? value !== null : value === 'true');

    const read = (records: MutationRecord[]) => {
      const now = performance.now();
      /** Whether `element` was hidden as the change `at` came: what changed later in the same go is undone. */
      const hidden = (element: Element, at: number) =>
        ['aria-hidden', 'inert'].some((name) => {
          const later = records.find(
            (record, i) => i > at && record.target === element && record.attributeName === name,
          );
          return hides(name, later ? later.oldValue : element.getAttribute(name));
        });
      const hider = (from: Element | null, at: number): Element | null => {
        for (let each = from; each; each = each.parentElement) if (hidden(each, at)) return each;
        return null;
      };
      records.forEach((record, at) => {
        const put = record.type === 'characterData' ? [record.target] : [...record.addedNodes];
        for (const node of put) {
          const text = node.textContent?.trim();
          const parent = node.parentElement;
          if (!text || !node.isConnected || !parent) continue;
          const inside = node instanceof Element ? [...node.querySelectorAll(REGION)] : [];
          if (node instanceof Element && node.matches(REGION)) inside.push(node);
          const around = parent.closest(REGION);
          for (const region of around ? [around] : inside) {
            const said = around ? text : region.textContent?.trim();
            if (!said) continue;
            const by = hider(around ? (node instanceof Element ? node : parent) : region, at);
            const from = since.get(region);
            const entry: Given = {
              text: said,
              role: region.getAttribute('role') ?? 'aria-live',
              hidden: by && (by.id ? `#${by.id}` : by.localName),
              ready: from === undefined ? 0 : Math.round(now - from),
              focused: false,
            };
            given.push(entry);
            last.set(region, entry);
          }
        }
      });
      for (const region of document.querySelectorAll(REGION)) {
        if (region.closest(COVER)) since.delete(region);
        else if (!since.has(region)) since.set(region, now);
      }
    };
    const observer = new MutationObserver(read);
    observer.observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-hidden', 'inert', 'role', 'aria-live'],
      attributeOldValue: true,
    });
    document.addEventListener('focusin', ({ target }) => {
      read(observer.takeRecords());
      const entry = target instanceof Element && !target.closest(COVER) && last.get(target);
      if (!entry) return;
      const open = target.cloneNode(true) as Element;
      for (const part of open.querySelectorAll(COVER)) part.remove();
      if (open.textContent?.includes(entry.text)) entry.focused = true;
    });
  });
}

/** What came into the live regions of `page` since it was loaded. */
export const given = (page: Page): Promise<Given[]> => page.evaluate(() => window.__osGiven);
