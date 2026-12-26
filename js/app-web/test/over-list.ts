/** A form in a dialog over its list (ui/form-dialog.tsx), as the administration's tests go through one. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';

/** The dialog called `title`, once it is there. */
export const opened = (title: string) => screen.findByRole('dialog', { name: title });

/** Opens the form of the row called `name` by its name, and waits for its own field "Name". */
export async function openRow(name: string): Promise<HTMLElement> {
  const link = await screen.findByRole('link', { name });
  link.focus();
  fireEvent.click(link);
  const dialog = await opened(`Edit ${name}`);
  await within(dialog).findByLabelText('Name');
  return dialog;
}

/** It has closed, the page says `said`, and the focus is on `focused`: the row's name, or else what is said. */
export async function closedSaying(said: string, focused = said): Promise<void> {
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByText(said)).toBeTruthy();
  await waitFor(() => expect(document.activeElement?.textContent).toBe(focused));
}
