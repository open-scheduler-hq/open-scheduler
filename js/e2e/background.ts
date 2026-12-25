/**
 * A page opened as a tab in the background, which it stays until it's brought to the front: it counts as hidden, gets
 * no frames and hears of no sizes. Its window may be another size than the one it's shown in, or have none to speak of
 * yet (one pixel). Headless browsers show every page, so this one is told that it's hidden.
 */
import type { Page } from '@playwright/test';

declare global {
  interface Window {
    __osToFront?: () => void;
  }
}

/**
 * Makes the pages that `page` opens from now on background tabs, in a window of `size` (else the page's own); answers
 * what brings the one open then to the front, in the page's own size.
 */
export async function inBackground(page: Page, size?: { width: number; height: number }): Promise<() => Promise<void>> {
  const own = page.viewportSize();
  if (!own) throw new Error('the page has no size of its own');
  await page.addInitScript(() => {
    let shown = false;
    const waiting = new Map<number, FrameRequestCallback>();
    const observers = new Set<{ again(): void }>();
    Object.defineProperty(document, 'visibilityState', { get: () => (shown ? 'visible' : 'hidden') });
    Object.defineProperty(document, 'hidden', { get: () => !shown });
    const [ask, cancel] = [window.requestAnimationFrame.bind(window), window.cancelAnimationFrame.bind(window)];
    let last = 0;
    window.requestAnimationFrame = (run) => {
      if (shown) return ask(run);
      last -= 1; // never one of the browser's own
      waiting.set(last, run);
      return last;
    };
    window.cancelAnimationFrame = (id) => {
      if (!waiting.delete(id)) cancel(id);
    };
    window.ResizeObserver = class extends ResizeObserver {
      readonly #targets = new Map<Element, ResizeObserverOptions | undefined>();
      constructor(heard: ResizeObserverCallback) {
        super((entries, observer) => {
          if (shown) heard(entries, observer);
        });
        observers.add(this);
      }
      override observe(target: Element, options?: ResizeObserverOptions): void {
        this.#targets.set(target, options);
        super.observe(target, options);
      }
      override unobserve(target: Element): void {
        this.#targets.delete(target);
        super.unobserve(target);
      }
      override disconnect(): void {
        this.#targets.clear();
        super.disconnect();
      }
      /** Hears of every size once more: those it missed. */
      again(): void {
        for (const [target, options] of this.#targets) {
          super.unobserve(target);
          super.observe(target, options);
        }
      }
    };
    window.__osToFront = () => {
      shown = true;
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
      for (const observer of observers) observer.again();
      for (const run of waiting.values()) ask(run);
      waiting.clear();
    };
  });
  if (size) await page.setViewportSize(size);
  return async () => {
    if (size) await page.setViewportSize(own);
    await page.evaluate(() => window.__osToFront?.());
  };
}
