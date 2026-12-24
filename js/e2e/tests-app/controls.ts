/**
 * Using the app's shared controls (js/app-web/src/ui) as a person does: a list of choices, a day, a time. With a mouse
 * (the desktop projects) they are MUI's menus and pickers, with a finger (the phones) the system's own controls; a page
 * may still have lists of its own, the browser's everywhere. Each step looks at which one it was given.
 */
import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures';

/** A choice by its words, or by the value it sends (a time zone, a country, an id). */
export type Choice = string | { value: string };

/** Whether the control is the browser's own, once it's there. */
function native(control: Locator): Promise<boolean> {
  return control.evaluate((element) => ['SELECT', 'INPUT'].includes(element.tagName));
}

/** The shared field around one of its controls. */
const fieldOf = (control: Locator) => control.locator('xpath=ancestor::*[@data-field][1]');

/**
 * The day or time named `label` in `scope`. By name alone, a day named "Day" would be its own part "Day" too: the parts
 * MUI's have for day, month and year each say which they are.
 */
export function dayField(scope: Locator | ReturnType<Locator['page']>, label: string): Locator {
  return scope.getByLabel(label, { exact: true }).and(scope.locator('[role="group"], input'));
}

/** Picks a choice from a list. */
export async function choose(list: Locator, choice: Choice): Promise<void> {
  if (await native(list)) {
    await list.selectOption(typeof choice === 'string' ? { label: choice } : choice);
    return;
  }
  const open = list.page().getByRole('listbox');
  await list.click();
  await (typeof choice === 'string'
    ? open.getByRole('option', { name: choice, exact: true })
    : open.locator(`[role="option"][data-value="${choice.value}"]`)
  ).click();
  await expect(open).toHaveCount(0);
}

/** Checks what a list shows, or the value it sends. */
export async function expectChosen(list: Locator, choice: Choice): Promise<void> {
  if (typeof choice === 'string') {
    await expect((await native(list)) ? list.locator('option:checked') : list).toHaveText(choice);
  } else {
    await expect((await native(list)) ? list : fieldOf(list).locator('input')).toHaveValue(choice.value);
  }
}

/** The choices of a list, in their order; it's closed again afterwards. */
export async function choicesOf(list: Locator): Promise<string[]> {
  if (await native(list)) return (await list.locator('option').allTextContents()).map((text) => text.trim());
  const open = list.page().getByRole('listbox');
  await list.click();
  await expect(open).toBeVisible();
  const choices = (await open.getByRole('option').allTextContents()).map((text) => text.trim());
  await list.page().keyboard.press('Escape');
  await expect(open).toHaveCount(0);
  return choices;
}

/** What to type into each part of a picker for `iso`: which part is which, its greatest value says, in every language. */
async function keysFor(parts: Locator, iso: string): Promise<string[]> {
  const [day, time] = iso.includes('T') ? iso.split('T') : iso.includes(':') ? [undefined, iso] : [iso, undefined];
  const [year = '', month = '', date = ''] = day?.split('-') ?? [];
  const [hour = '', minute = ''] = time?.split(':') ?? [];
  const twelve = (Number(hour) % 12 || 12).toString().padStart(2, '0');
  let months = day === undefined ? 0 : 1;
  return (await parts.evaluateAll((all) => all.map((part) => part.getAttribute('aria-valuemax')))).map((most) => {
    if (most === '9999') return year;
    if (most === '59') return minute;
    if (most === '23') return hour;
    if (Number(most) >= 28) return date;
    if (most !== '12') return Number(hour) < 12 ? 'a' : 'p';
    // Twelve months, or an hour of a clock with a.m. and p.m.: the day comes first.
    months -= 1;
    return months === 0 ? month : twelve;
  });
}

async function enter(field: Locator, iso: string): Promise<void> {
  if (await native(field)) {
    await field.fill(iso);
    return;
  }
  const parts = field.getByRole('spinbutton');
  for (const [index, keys] of (await keysFor(parts, iso)).entries()) {
    await parts.nth(index).click();
    // Key by key, as a person does: the page is drawn between two of them.
    await field.page().keyboard.type(keys, { delay: 30 });
  }
  await expectDay(field, iso);
}

/** Types a day (`2027-03-04`), or a day with its time (`2027-03-04T09:30`), in the order the field has. */
export const setDay = enter;

/** Types a time (`09:30`). */
export const setTime = enter;

/** The value of a day or a time, as it's sent: ISO text, '' for none. */
export async function dayOf(field: Locator): Promise<string> {
  return (await native(field)) ? field.inputValue() : fieldOf(field).locator('input[type="hidden"]').inputValue();
}

/** Checks the value of a day or a time, as it's sent. */
export async function expectDay(field: Locator, iso: string): Promise<void> {
  await expect((await native(field)) ? field : fieldOf(field).locator('input[type="hidden"]')).toHaveValue(iso);
}

/**
 * Checks that nothing on the screen says `words`: not the page's main part, nor a dialog over it, which stands beside
 * it. While one is open the main part is hidden from a screen reader, so its role doesn't find it.
 */
export async function expectNoWords(page: Page, words: RegExp): Promise<void> {
  await expect(page.locator('main')).not.toContainText(words);
  await expect(page.getByRole('dialog').filter({ hasText: words })).toHaveCount(0);
}
