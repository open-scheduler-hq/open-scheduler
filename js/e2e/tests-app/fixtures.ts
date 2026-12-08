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

const watched = new WeakMap<Page, string[]>();

/** Reports `page`'s CSP violations and page errors into the list `problems(page)` answers. */
export async function watch(page: Page): Promise<void> {
  if (watched.has(page)) return;
  const problems: string[] = [];
  watched.set(page, problems);
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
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
