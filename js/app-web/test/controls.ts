/**
 * How a unit test uses the app's shared controls (`src/ui`): a list of choices, a day, a time. `field` is what
 * `getByLabelText(label)` finds: the system's own control with a finger, as the tests run by default, and MUI's after
 * `mouse()`. Each helper does what is right for the one it is given.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect } from 'vitest';
import { pointer } from './pointer';

/** This test uses a mouse: MUI's menus and pickers. Before anything is drawn; the next test has a finger again. */
export function mouse(): void {
  pointer.coarse = false;
}

const wanted = (label: string) => (_: string, element: Element | null) => element?.textContent?.trim() === label;

/** Picks the choice named `label` from a list. */
export async function choose(field: HTMLElement, label: string): Promise<void> {
  if (field instanceof HTMLSelectElement) {
    const option = [...field.options].find((item) => item.textContent?.trim() === label);
    if (!option) throw new Error(`no choice "${label}" in ${[...field.options].map((item) => item.textContent)}`);
    fireEvent.change(field, { target: { value: option.value } });
    return;
  }
  fireEvent.mouseDown(field);
  const list = await screen.findByRole('listbox');
  // Waits for it, as a person would: a list can be opened before what it offers is read.
  fireEvent.click(await within(list).findByText(wanted(label), { selector: '[role="option"]' }));
  // Until it's gone, not only fading: it has the field's name too.
  await waitFor(() => expect(document.querySelector('[role="listbox"]')).toBeNull());
}

/** The choice a list shows. */
export function chosen(field: HTMLElement): string {
  const text = field instanceof HTMLSelectElement ? field.selectedOptions[0]?.textContent : field.textContent;
  return text?.trim() ?? '';
}

/** Which part of a day or a time a picker's section holds, by the most it takes: every language alike. */
function digitsOf(section: HTMLElement, iso: { day?: string; time?: string }): string {
  const [year = '', month = '', day = ''] = iso.day?.split('-') ?? [];
  const [hour = '', minute = ''] = iso.time?.split(':') ?? [];
  switch (Number(section.getAttribute('aria-valuemax'))) {
    case 9999:
      return year;
    case 12:
      return month;
    case 23:
      return hour;
    case 59:
      return minute;
    default:
      return day;
  }
}

async function type(field: HTMLElement, iso: { day?: string; time?: string }, value: string): Promise<void> {
  if (field instanceof HTMLInputElement) {
    fireEvent.change(field, { target: { value } });
    return;
  }
  const user = userEvent.setup();
  for (const section of within(field).getAllByRole('spinbutton')) {
    await user.click(section);
    await user.keyboard(digitsOf(section, iso));
  }
  await act(async () => (document.activeElement as HTMLElement | null)?.blur());
}

/** Enters a day (`2027-03-04`), in the field's own order. */
export function setDay(field: HTMLElement, iso: string): Promise<void> {
  return type(field, { day: iso }, iso);
}

/** Enters a time (`09:30`), in a language with 24 hours. */
export function setTime(field: HTMLElement, iso: string): Promise<void> {
  return type(field, { time: iso }, iso);
}

/** Enters a day with its time (`2027-03-04T09:30`), in a language with 24 hours. */
export function setDayTime(field: HTMLElement, iso: string): Promise<void> {
  const [day = '', time = ''] = iso.split('T');
  return type(field, { day, time }, iso);
}

/** The value a day or a time sends: ISO text, '' for none. */
export function dayOf(field: HTMLElement): string {
  if (field instanceof HTMLInputElement) return field.value;
  const holder = field.closest('[data-field]')?.querySelector<HTMLInputElement>('input[type="hidden"]');
  if (!holder) throw new Error('not a field of a day or a time');
  return holder.value;
}

/** The open menu's entry `name`, or null. */
export const menuEntry = (name: string) => screen.queryByRole('menuitem', { name });

/** Opens a row's menu of actions ("Actions for Bob"), when it has one; another row's, if it is open, closes. */
export async function openRowMenu(row: HTMLElement): Promise<void> {
  const open = screen.queryByRole('menu');
  if (open) {
    fireEvent.keyDown(open, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  }
  const button = within(row).queryByRole('button', { name: /^Actions for/ });
  if (!button) return;
  button.focus(); // as a press does, for the menu to give the focus back
  fireEvent.click(button);
  await screen.findByRole('menu');
}

/** Presses `name` in a row's open menu, and waits until it has closed or, where the action asks first, asks. */
export async function pressInMenu(name: string): Promise<void> {
  const entry = screen.getByRole('menuitem', { name });
  fireEvent.click(entry);
  await waitFor(() => {
    if (screen.queryByRole('menuitem', { name: /^(Keep it|No)$/ })) return;
    expect(screen.queryByRole('menu')).toBeNull();
  });
}
