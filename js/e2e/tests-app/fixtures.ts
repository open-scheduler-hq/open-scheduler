/**
 * The app's tests' `test`: every page it hands out, and every page a test watches with `watch`, fails the test on a
 * content security policy violation (an init script reports each) or an error thrown in the page.
 */
import { test as base, expect, type Page } from '@playwright/test';

declare global {
  interface Window {
    __osReport?: (text: string) => void;
  }
}

/**
 * What WebKit reports as a page error and is none. A request the page's next navigation cuts off reads "Fetch API
 * cannot load … due to access control checks" (only the app's own origin, where no such check applies). And a resize
 * observer whose work goes on in the next frame: Chromium's window gets that event too, and Playwright leaves it out.
 */
function harmless({ name, message }: Error): boolean {
  if (message === 'ResizeObserver loop completed with undelivered notifications.') return true;
  const own = `/127.0.0.1:${process.env.OS_APP_E2E_PORT}/`; // Playwright splits the text at its first colon
  return (
    name.startsWith('Fetch API cannot load') && message.startsWith(own) && message.endsWith('access control checks.')
  );
}

const watched = new WeakMap<Page, string[]>();

/** Reports `page`'s CSP violations and page errors into the list `problems(page)` answers. */
export async function watch(page: Page): Promise<void> {
  if (watched.has(page)) return;
  const problems: string[] = [];
  watched.set(page, problems);
  page.on('pageerror', (error) => {
    if (!harmless(error)) problems.push(`page error: ${error.message}`);
  });
  await page.exposeFunction('__osReport', (text: string) => problems.push(text));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__osReport?.(
        `CSP: ${event.violatedDirective} blocked ${event.blockedURI || 'inline'} (${event.sourceFile}:${event.lineNumber})`,
      );
    });
  });
}

export function problems(page: Page): readonly string[] {
  return watched.get(page) ?? [];
}

export const test = base.extend({
  page: async ({ page }, use) => {
    await watch(page);
    await use(page);
    expect(problems(page)).toEqual([]);
  },
});

export { expect };
