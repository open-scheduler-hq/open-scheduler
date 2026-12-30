/** `/visit#visit=…`: a visitor confirms, follows and cancels a booking, and deletes what is kept of them (§6.5). */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { type Handler, json, refused } from './fake-api';
import { apiFor, renderApp } from './render';
import { LINK, ROUTES, sentTo, VISIT, visitShown } from './visitors';

const PAGE = `/visit#visit=${VISIT}`;
const unconfirmed = visitShown({
  state: 'unconfirmed',
  can_confirm: true,
  can_cancel: false,
  name: null,
  email: null,
  email_confirmed: false,
  forgetting: { now: 1, cancels: 0, later: 0 },
  kept_until: '2027-03-16T08:00:00Z',
});

const visiting = (visit = visitShown(), routes: Record<string, Handler> = {}) =>
  apiFor(null, undefined, { [ROUTES.visit]: () => json(visit), ...routes });

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

/** A page gives its heading the focus just after it is drawn: on a slow machine that came after a test's own `focus()`. */
const pageHasFocus = () =>
  waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));

describe('a visitor’s page', () => {
  it('changes nothing by being opened, and confirms with its button', async () => {
    const api = visiting(unconfirmed, { [ROUTES.confirm]: () => json(visitShown()) });
    renderApp(PAGE, api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Camera' })).toBeTruthy();
    expect(screen.getByText('Nothing is booked yet. Confirm by Mar 16, 2027, 9:00 AM.')).toBeTruthy();
    expect(screen.queryByText(/only way back/)).toBeNull();
    expect(sentTo(api.requests, ROUTES.confirm)).toEqual([]);
    await pageHasFocus();
    screen.getByRole('button', { name: 'Confirm' }).focus();
    press('Confirm');
    const said = await screen.findByText('Acme decides. You’ll get an email.');
    // The button is gone: whoever has only the keyboard goes on where it says what became of it.
    await waitFor(() => expect(document.activeElement).toBe(said));
    expect(sentTo(api.requests, ROUTES.confirm).map((request) => request.body)).toEqual([{ visit: VISIT }]);
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
    for (const request of api.requests) expect(`${request.path}?${request.query}`).not.toContain(VISIT);
  });

  it('says before the address is confirmed that somebody else may have typed it, and deletes the request', async () => {
    const api = visiting(unconfirmed, { [ROUTES.forget]: () => json({ stays: false, later: 0 }) });
    renderApp(PAGE, api);
    expect(await screen.findByRole('heading', { level: 2, name: 'If this wasn’t you' })).toBeTruthy();
    expect(screen.getByText(/^Somebody asked for this with your email address\. You can ignore it/)).toBeTruthy();
    expect(screen.getByText(/is deleted on Mar 16, 2027/)).toBeTruthy();
    // Nothing that was entered, not even that it's kept: whoever typed the address wrote it.
    for (const label of ['Your name', 'Your email address', 'Note', 'What is kept of you'])
      expect(screen.queryByText(label)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete my data' })).toBeNull();
    press('Delete this request');
    expect(screen.getByText('What was entered is deleted for good.')).toBeTruthy();
    press('Yes, delete it');
    expect(await screen.findByRole('heading', { level: 1, name: 'The request is deleted' })).toBeTruthy();
    expect(sentTo(api.requests, ROUTES.forget)).toHaveLength(1);
  });

  it('has no “Confirm” once the link isn’t in use any more, and says why', async () => {
    let visit = unconfirmed;
    const api = visiting(visit, {
      [ROUTES.visit]: () => json(visit),
      [ROUTES.confirm]: () => {
        visit = { ...unconfirmed, can_confirm: false, book: null };
        return refused(404, 'products.visit_gone');
      },
    });
    renderApp(PAGE, api);
    const confirm = await screen.findByRole('button', { name: 'Confirm' });
    await pageHasFocus();
    confirm.focus();
    press('Confirm');
    const said = await screen.findByText(/^This can’t be confirmed any more/);
    await waitFor(() => expect(document.activeElement).toBe(said));
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull(); // said once
    expect(screen.getByRole('button', { name: 'Delete this request' })).toBeTruthy();
  });

  it('says plainly that the time was taken meanwhile, and offers another', async () => {
    renderApp(PAGE, visiting(unconfirmed, { [ROUTES.confirm]: () => refused(409, 'products.visit_taken') }));
    await screen.findByRole('heading', { level: 1, name: 'Camera' });
    press('Confirm');
    expect((await screen.findByRole('alert')).textContent).toContain('It isn’t free at that time.');
    expect(screen.getByRole('link', { name: 'Choose another time' }).getAttribute('href')).toBe(`/book#link=${LINK}`);
  });

  it('goes on at what was refused, and offers no other time for a busy server', async () => {
    const busy = () => refused(503, 'database.busy');
    renderApp(PAGE, visiting(unconfirmed, { [ROUTES.confirm]: busy, [ROUTES.forget]: busy }));
    await screen.findByRole('heading', { level: 1, name: 'Camera' });
    await pageHasFocus();
    screen.getByRole('button', { name: 'Confirm' }).focus();
    press('Confirm');
    const said = await screen.findByRole('alert');
    await waitFor(() => expect(document.activeElement).toBe(said));
    expect(said.textContent).toMatch(/^The server is busy.*Try again in a minute\.$/);
    expect(screen.queryByRole('link', { name: 'Choose another time' })).toBeNull();
    press('Delete this request');
    press('Yes, delete it');
    await waitFor(() => expect(screen.getByRole('alert')).not.toBe(said));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('alert')));
    expect(screen.getByRole('alert').textContent).toMatch(/^The server is busy/);
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy(); // nothing was deleted
  });

  it.each([
    ['confirmed', {}, 'Booked', 'It’s booked for you.'],
    ['declined', { can_cancel: false }, 'Declined', 'Acme declined it.'],
    ['cancelled', { can_cancel: false }, 'Cancelled', 'This booking was cancelled.'],
  ] as const)('says how it stands: %s, with the comment', async (state, more, tag, text) => {
    renderApp(PAGE, visiting(visitShown({ ...more, state, comment: 'Ask for Ada' })));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByText(tag)).toBeTruthy();
    expect(screen.getByText('Ask for Ada')).toBeTruthy();
    expect(Boolean(screen.queryByRole('button', { name: 'Cancel the booking' }))).toBe(state === 'confirmed');
  });

  it('says that the time is over for who confirms too late', async () => {
    const over = { code: 'value.invalid', params: { reason: 'past' } };
    const confirm = () => refused(409, 'products.visit_refused', { params: { issues: [over] } });
    renderApp(PAGE, visiting(unconfirmed, { [ROUTES.confirm]: confirm }));
    await screen.findByRole('heading', { level: 1, name: 'Camera' });
    press('Confirm');
    expect((await screen.findByRole('alert')).textContent).toContain('This time is over. Pick a later one.');
    expect(screen.getByRole('link', { name: 'Choose another time' })).toBeTruthy();
  });

  it('says when it’s due back, that it’s overdue and that it’s back', async () => {
    const out = { now: 0, cancels: 0, later: 1 };
    let visit = visitShown({ state: 'confirmed', handed_out: true, can_cancel: false, forgetting: out });
    const api = visiting(visit, { [ROUTES.visit]: () => json(visit) });
    renderApp(PAGE, api);
    expect(await screen.findByText('You have it. It’s due back Mar 22, 2027, 11:00 AM.')).toBeTruthy();
    visit = { ...visit, overdue: true };
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByText(/^It was due back Mar 22, 2027, 11:00 AM/)).toBeTruthy();
    visit = { ...visit, overdue: false, returned: true };
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByText('It’s back. Thank you.')).toBeTruthy();
  });

  it('cancels once asked twice', async () => {
    const gone = visitShown({ state: 'cancelled', can_cancel: false });
    const api = visiting(visitShown(), { [ROUTES.cancel]: () => json(gone) });
    renderApp(PAGE, api);
    await screen.findByRole('heading', { level: 1, name: 'Camera' });
    press('Cancel the booking');
    expect(sentTo(api.requests, ROUTES.cancel)).toEqual([]);
    press('Yes, cancel it');
    expect(await screen.findByText('This booking was cancelled.')).toBeTruthy();
  });

  it('says that its address is the only way back where nothing was emailed, with “Copy”', async () => {
    renderApp(PAGE, visiting(visitShown({ email_confirmed: false })));
    expect(await screen.findByText(/^This page’s address is the only way back to your booking/)).toBeTruthy();
    expect(screen.getByLabelText('Address of your booking')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(screen.getByText('Acme decides. Come back to this page to see the answer.')).toBeTruthy();
  });

  it('shows all that is kept, and says before deleting it that the booking goes too', async () => {
    const api = visiting(visitShown({ note: 'For the fair' }), {
      [ROUTES.forget]: () => json({ stays: false, later: 0 }),
    });
    renderApp(PAGE, api);
    expect(await screen.findByText('vera@x.example')).toBeTruthy();
    for (const text of ['Vera', 'For the fair', 'Mar 15, 2027', 'Apr 21, 2027'])
      expect(screen.getByText(text)).toBeTruthy();
    press('Delete my data');
    expect(
      screen.getByText(
        'The name, email address and note are deleted for good. One booking or request ahead is cancelled.',
      ),
    ).toBeTruthy();
    expect(sentTo(api.requests, ROUTES.forget)).toEqual([]);
    press('Yes, delete it');
    expect(await screen.findByRole('heading', { level: 1, name: 'Your data is deleted' })).toBeTruthy();
    expect(screen.queryByText('vera@x.example')).toBeNull();
    expect(screen.getByRole('link', { name: 'Book again' }).getAttribute('href')).toBe(`/book#link=${LINK}`);
  });

  it('doesn’t speak of cancelling for a booking that is over', async () => {
    const over = { now: 1, cancels: 0, later: 0 };
    renderApp(PAGE, visiting(visitShown({ state: 'confirmed', can_cancel: false, forgetting: over })));
    await screen.findByRole('heading', { level: 1, name: 'Camera' });
    press('Delete my data');
    expect(screen.getByText('The name, email address and note are deleted for good.')).toBeTruthy();
  });

  it('says how much goes with the address, and on the last page what stays until it’s back', async () => {
    const all = { now: 3, cancels: 2, later: 1 };
    const api = visiting(visitShown({ forgetting: all }), {
      [ROUTES.forget]: () => json({ stays: false, later: 1 }),
    });
    renderApp(PAGE, api);
    await screen.findByRole('heading', { level: 1, name: 'Camera' });
    press('Delete my data');
    const loan = 'One loan is out: its data is deleted once the item is back.';
    expect(
      screen.getByText(
        `The names, email addresses and notes of all 3 bookings and requests with this address are deleted for good. 2 bookings and requests ahead are cancelled. ${loan}`,
      ),
    ).toBeTruthy();
    press('Yes, delete it');
    expect(await screen.findByRole('heading', { level: 1, name: 'Your data is deleted' })).toBeTruthy();
    expect(screen.getByText(loan)).toBeTruthy();
  });

  it('stays while the visitor has the item, says that it goes once it’s back, and asks no more', async () => {
    const out = { now: 0, cancels: 0, later: 1 };
    let visit = visitShown({ state: 'confirmed', handed_out: true, can_cancel: false, forgetting: out });
    const api = visiting(visit, {
      [ROUTES.visit]: () => json(visit),
      [ROUTES.forget]: () => {
        visit = { ...visit, leaving: true };
        return json({ stays: true, later: 1 });
      },
    });
    renderApp(PAGE, api);
    const button = await screen.findByRole('button', { name: 'Delete my data' });
    button.focus();
    press('Delete my data');
    expect(screen.getByText('One loan is out: its data is deleted once the item is back.')).toBeTruthy();
    press('Yes, delete it');
    const said = await screen.findByText('You had your data deleted. This goes once the item is back.');
    await waitFor(() => expect(document.activeElement).toBe(said));
    expect(screen.getByRole('heading', { level: 1, name: 'Camera' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete my data' })).toBeNull();
    expect(screen.queryByText('Deleted on')).toBeNull();
    // Asked for something since: that can be deleted.
    visit = { ...visit, forgetting: { now: 1, cancels: 1, later: 1 } };
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByRole('button', { name: 'Delete my data' })).toBeTruthy();
  });

  it('says that there is nothing at an address that opens nothing', async () => {
    const api = visiting(visitShown(), { [ROUTES.visit]: () => refused(404, 'products.visit_gone') });
    renderApp(PAGE, api);
    expect(await screen.findByRole('heading', { level: 1, name: 'There’s no booking here' })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe('There’s no booking here · Open Scheduler'));
  });
});
