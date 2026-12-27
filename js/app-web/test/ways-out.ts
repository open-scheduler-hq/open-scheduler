/**
 * The ways out of a form's dialog (`FormDialog`), for the tests of the forms that are one: what each form counts as
 * entered, and that it goes without a question where nothing was. How the dialog asks is tested in form-dialog.test.tsx.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';

const button = (dialog: HTMLElement, name: string) => within(dialog).getByRole('button', { name });

const WAYS: Record<string, (dialog: HTMLElement) => void> = {
  Escape: (dialog) => {
    fireEvent.keyDown(dialog, { key: 'Escape' });
  },
  'its close button': (dialog) => {
    fireEvent.click(button(dialog, 'Close'));
  },
  '“Cancel”': (dialog) => {
    fireEvent.click(button(dialog, 'Cancel'));
  },
};

export type Way = 'Escape' | 'its close button' | '“Cancel”';
export const ALL_WAYS: Way[] = ['Escape', 'its close button', '“Cancel”'];

const asked = (dialog: HTMLElement) => within(dialog).queryByRole('group', { name: 'Discard your changes?' });

/** What a press changed is seen once it is drawn. */
const drawn = () => act(() => new Promise((done) => setTimeout(done, 5)));

/** Something was entered: each way out asks, and “Keep editing” keeps the dialog. */
export async function expectAsks(dialog: HTMLElement, ways: Way[] = ALL_WAYS): Promise<void> {
  await drawn();
  for (const way of ways) {
    WAYS[way]?.(dialog);
    expect(dialog.isConnected, `open after ${way}`).toBe(true);
    expect(asked(dialog), way).toBeTruthy();
    fireEvent.click(button(dialog, 'Keep editing'));
    expect(asked(dialog), way).toBeNull();
  }
}

/** Nothing was entered: it closes at once. */
export async function expectCloses(dialog: HTMLElement, way: Way): Promise<void> {
  await drawn();
  WAYS[way]?.(dialog);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

/** `name` stays in view: it is not in the part that scrolls. */
export function expectInFoot(dialog: HTMLElement, ...names: string[]): void {
  const body = dialog.querySelector('.dialog-body') as HTMLElement;
  for (const name of names) {
    expect(within(dialog).getByText(name, { selector: 'button, a' }), name).toBeTruthy();
    expect(within(body).queryByText(name, { selector: 'button, a' }), name).toBeNull();
  }
}
