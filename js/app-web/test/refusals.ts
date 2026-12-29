/** What a page does with what its timeline, calendar or list refused or couldn't read, in the pages' tests. */
import { act, screen } from '@testing-library/react';
import { expect } from 'vitest';

type Handler = (event: Event) => unknown;

/** The element tells the page `on`, `os-<type>`; returns whether the page says it itself. */
async function tell(props: Record<string, unknown>, on: string, type: string, message?: string): Promise<boolean> {
  const detail =
    message === undefined ? { warnings: [] } : { problem: { status: 409, code: 'booking.conflict' }, message };
  const event = new CustomEvent(`os-${type}`, { cancelable: true, detail });
  await act(async () => void (await (props[on] as Handler)(event)));
  return event.defaultPrevented;
}

/** `props`: what the page's element has now. */
export async function expectSaysRefusals(props: () => Record<string, unknown>): Promise<void> {
  const said = () => screen.queryAllByRole('alert').map((alert) => alert.textContent);
  const refuse = (message: string) => tell(props(), 'onBookingRejected', 'booking-rejected', message);
  const fail = (message: string) => tell(props(), 'onError', 'error', message);
  const read = () => tell(props(), 'onLoaded', 'loaded');

  // Refused again, the same sentence comes anew: the eye sees it come, and a screen reader says it again.
  expect(await refuse('Taken.')).toBe(true);
  const [first] = screen.getAllByRole('alert');
  expect(await refuse('Taken.')).toBe(true);
  expect(said()).toEqual(['Taken.']);
  expect(screen.getByRole('alert')).not.toBe(first);

  // A read puts the bars right, and leaves why they went back; what couldn't be read goes with the next that works.
  expect(await fail('No connection.')).toBe(true);
  expect(said()).toEqual(['Taken.', 'No connection.']);
  await read();
  expect(said()).toEqual(['Taken.']);

  // A read that fails for the same reason as the change says nothing new, nor does one that fails again.
  const kept = screen.getByRole('alert');
  await fail('Taken.');
  expect(screen.getAllByRole('alert')).toEqual([kept]);
  await read();
  await tell(props(), 'onBookingSaved', 'booking-saved');
  expect(said()).toEqual([]);
  await fail('No connection.');
  const failed = screen.getByRole('alert');
  await fail('No connection.');
  expect(screen.getByRole('alert')).toBe(failed);
  await read();
  expect(said()).toEqual([]);
}
