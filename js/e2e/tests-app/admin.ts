/** Reaching the admin areas as a person does: the user menu's links, then a section's link (part G). */
import type { Locator, Page } from '@playwright/test';
import type { Person } from './api';
import { expect } from './fixtures';
import { navigation } from './session';
import type { textsOf } from './texts';

type Texts = ReturnType<typeof textsOf>;

/** Opens the user menu's `link` (`app.shell.administration` or `app.shell.instanceAdministration`). */
export async function openFromMenu(page: Page, who: Person, link: string, t: Texts): Promise<void> {
  // The approvals link joins the header once the workspaces are read, and moves this button: a press it moves under is
  // no click, so press again, as a person would. A phone's Menu closes as the page changes, after a sign-in too: open it
  // again then.
  let nav = await navigation(page, t);
  await expect(async () => {
    nav = await navigation(page, t);
    const menu = nav.getByRole('button', { name: who.name, exact: true });
    if ((await menu.getAttribute('aria-expanded', { timeout: 500 })) !== 'true') await menu.click({ timeout: 1_000 });
    await expect(menu).toHaveAttribute('aria-expanded', 'true', { timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await nav.getByRole('link', { name: t(link), exact: true }).click();
}

/** Opens the admin area's section `label` (a text's key) from its side navigation (`area`: its name's key). */
export async function openSection(page: Page, area: string, label: string, t: Texts): Promise<void> {
  await page
    .getByRole('navigation', { name: t(area), exact: true })
    .getByRole('link', { name: t(label), exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t(label));
}

/** Opens a row's folded actions, when they're folded: once the row is there, since a list comes after its heading. */
export async function openRowActions(row: Locator): Promise<void> {
  await expect(row).toBeVisible();
  const fold = row.getByRole('button', { name: /^(Actions for|Aktionen für)/ });
  if ((await fold.count()) > 0 && (await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
}

/**
 * The shown checkboxes and radios in `main` that don't sit beside their label: a box wider than
 * 32 px, or label text whose first line doesn't start just right of the box. Each as its label's text. The first
 * line is the first text after the box, measured on its own: an element around the text (a hint below it) is taller
 * than the line, and a label may wrap.
 */
export function misplacedChoices(page: Page): Promise<string[]> {
  return page.locator('main').evaluate((main) => {
    const found: string[] = [];
    for (const input of main.querySelectorAll<HTMLInputElement>('input[type="checkbox"], input[type="radio"]')) {
      const label = input.closest('label');
      // MUI's own input lies unseen over the box it draws, as large as what a finger may press.
      const drawn = getComputedStyle(input).opacity === '0' ? (input.nextElementSibling ?? input) : input;
      const box = drawn.getBoundingClientRect();
      if (!label || box.width === 0) continue;
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      let line: DOMRect | undefined;
      for (let node = walker.nextNode(); node && !line; node = walker.nextNode()) {
        if (!(input.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        if (!node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        line = [...range.getClientRects()].find((rect) => rect.width > 0);
      }
      if (!line) continue;
      const middle = (rect: DOMRect) => rect.top + rect.height / 2;
      const beside =
        line.left >= box.right - 1 && line.left - box.right <= 24 && Math.abs(middle(line) - middle(box)) <= 12;
      if (box.width > 32 || !beside) found.push(label.textContent?.trim() ?? '');
    }
    return found;
  });
}

/** The buttons in `main` that nothing styles, as their text: they have the browser's font, not the page's. */
export function unstyledButtons(page: Page): Promise<string[]> {
  return page.locator('main button').evaluateAll((buttons) => {
    const { fontFamily } = getComputedStyle(document.body);
    return buttons
      .filter((button) => getComputedStyle(button).fontFamily !== fontFamily)
      .map((button) => button.textContent?.trim() ?? '');
  });
}

/** The headers of `table` that take more than one line, as `text: lines` (a word broken inside reads as two). */
export function wrappedHeaders(table: Locator): Promise<string[]> {
  return table.locator('thead th').evaluateAll((cells) =>
    cells.flatMap((cell) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      const tops = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => rect.top));
      return tops.size > 1 ? [`${cell.textContent}: ${tops.size}`] : [];
    }),
  );
}
