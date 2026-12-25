/**
 * `Spoken`, in the parts that use it: a message is on the page at once, and a screen reader is given it when it can
 * hear it. (With real dialogs, in Chromium: js/e2e/tests-app/heard.spec.ts.)
 */
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusLine } from '../src/admin/status-line';
import { Notice } from '../src/ui/notice';
import { renderPart } from './part';

/** The page, behind a dialog while it's `covered`. */
const page = (covered: boolean, note: string | null) => (
  <div aria-hidden={covered || undefined}>
    <StatusLine>{note}</StatusLine>
  </div>
);

const region = (role = 'status') => screen.getByRole(role, { hidden: true });
/** What of a region a screen reader has. */
const said = (role?: string) =>
  [...region(role).childNodes]
    .filter((node) => !(node instanceof Element && node.closest('[aria-hidden="true"]')))
    .map((node) => node.textContent)
    .join('');
/** Longer than a region must have been there. */
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 250));

describe('Spoken', () => {
  it('gives a region that is there its text at once, and only once', async () => {
    const { again } = renderPart(page(false, null));
    expect(region().childNodes).toHaveLength(0);
    await aWhile();
    again(page(false, 'Saved.'));
    expect(said()).toBe('Saved.');
    const [given] = region().childNodes;
    again(page(false, 'Saved.'));
    await aWhile();
    expect(region().childNodes[0]).toBe(given);
    again(page(false, null));
    expect(region().childNodes).toHaveLength(0);
  });

  it('shows a text while the page is covered, and gives it when nothing covers the page any more', async () => {
    const { again } = renderPart(page(true, null));
    await aWhile();
    again(page(true, 'Deleted.'));
    expect(region().textContent).toBe('Deleted.');
    await aWhile();
    expect(said()).toBe('');
    const [shown] = region().childNodes;
    again(page(false, 'Deleted.'));
    // Not in the same moment: the screen reader has to find the region first.
    expect(said()).toBe('');
    await waitFor(() => expect(said()).toBe('Deleted.'));
    expect(region().textContent).toBe('Deleted.');
    // Put in, not uncovered: that's what is read out.
    expect(region().childNodes[0]).not.toBe(shown);
  });

  it('gives a text that comes with its region a moment later', async () => {
    renderPart(
      <Notice kind="success" role="status">
        Imported.
      </Notice>,
    );
    expect([region().textContent, said()]).toEqual(['Imported.', '']);
    await waitFor(() => expect(said()).toBe('Imported.'));
  });

  it('leaves an alert and a message the focus goes to as they are', () => {
    renderPart(
      <>
        <Notice kind="error">Refused.</Notice>
        <Notice kind="success" role="status" tabIndex={-1}>
          Booked.
        </Notice>
      </>,
    );
    expect([said('alert'), said()]).toEqual(['Refused.', 'Booked.']);
  });
});
