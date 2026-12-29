/** `/visit#visit=…`: a visitor confirms, follows and cancels a booking, and deletes what is kept of them (§6.5). */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { type Handler, json, refused } from './fake-api';
import { apiFor, renderApp } from './render';
import { LINK, ROUTES, sentTo, VISIT, visitShown } from './visitors';

const PAGE = `/visit#visit=${VISIT}`;
const unconfirmed = visitShown({
  state: 'unconfirmed',
  can_cancel: false,
  email_confirmed: false,
  forgetting_cancels: false,
  kept_until: '2027-03-16T08:00:00Z',
});

const visiting = (visit = visitShown(), routes: Record<string, Handler> = {}) =>
  apiFor(null, undefined, { [ROUTES.visit]: () => json(visit), ...routes });

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('a visitor’s page', () => {
  it('changes nothing by being opened, and confirms with its button', async () => {
    const api = visiting(unconfirmed, { [ROUTES.confirm]: () => json(visitShown()) });
    renderApp(PAGE, api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Camera' })).toBeTruthy();
    expect(screen.getByText('Nothing is booked yet. Confirm by Mar 16, 2027, 9:00 AM.')).toBeTruthy();
    expect(screen.queryByText(/only way back/)).toBeNull();
    expect(sentTo(api.requests, ROUTES.confirm)).toEqual([]);
    screen.getByRole('button', { name: 'Confirm' }).focus();
    press('Confirm');
    const said = await screen.findByText('Acme decides. You’ll get an email.');
    // The button is gone: whoever has only the keyboard goes on where it says what became of it.
    await waitFor(() => expect(document.activeElement).toBe(said));
    expect(sentTo(api.requests, ROUTES.confirm).map((request) => request.body)).toEqual([{ visit: VISIT }]);
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
    for (const request of api.requests) expect(`${request.path}?${request.query}`).not.toContain(VISIT);
  });

  it('says plainly that the time was taken meanwhile, and offers another', async () => {
    renderApp(PAGE, visiting(unconfirmed, { [ROUTES.confirm]: () => refused(409, 'products.visit_taken') }));
    await screen.findByRole('heading', { level: 1, name: 'Camera' });
    press('Confirm');
    expect((await screen.findByRole('alert')).textContent).toContain('It isn’t free at that time.');
    expect(screen.getByRole('link', { name: 'Choose another time' }).getAttribute('href')).toBe(`/book#link=${LINK}`);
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

  it('says when it’s due back, that it’s overdue and that it’s back', async () => {
    let visit = visitShown({ state: 'confirmed', handed_out: true, can_cancel: false, can_forget: false });
    const api = visiting(visit, { [ROUTES.visit]: () => json(visit) });
    renderApp(PAGE, api);
    expect(await screen.findByText('You have it. It’s due back Mar 22, 2027, 11:00 AM.')).toBeTruthy();
    // A loan that is out: its person can't be forgotten, and the page says so in the button's place.
    expect(screen.getByText('You have the item now. You can delete your data once it’s back.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete my data' })).toBeNull();
    visit = { ...visit, overdue: true };
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByText(/^It was due back Mar 22, 2027, 11:00 AM/)).toBeTruthy();
    visit = { ...visit, overdue: false, returned: true, can_forget: true };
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
      [ROUTES.forget]: () => new Response(null, { status: 204 }),
    });
    renderApp(PAGE, api);
    expect(await screen.findByText('vera@x.example')).toBeTruthy();
    for (const text of ['Vera', 'For the fair', 'Mar 15, 2027', 'Apr 21, 2027'])
      expect(screen.getByText(text)).toBeTruthy();
    press('Delete my data');
    expect(screen.getByText(/^This cancels your booking too\./)).toBeTruthy();
    expect(sentTo(api.requests, ROUTES.forget)).toEqual([]);
    press('Yes, delete it');
    expect(await screen.findByRole('heading', { level: 1, name: 'Your data is deleted' })).toBeTruthy();
    expect(screen.queryByText('vera@x.example')).toBeNull();
    expect(screen.getByRole('link', { name: 'Book again' }).getAttribute('href')).toBe(`/book#link=${LINK}`);
  });

  it('doesn’t speak of cancelling for a booking that is over', async () => {
    renderApp(PAGE, visiting(visitShown({ state: 'confirmed', can_cancel: false, forgetting_cancels: false })));
    await screen.findByRole('heading', { level: 1, name: 'Camera' });
    press('Delete my data');
    expect(screen.getByText('Your name, email address and note are deleted for good.')).toBeTruthy();
  });

  it('says that there is nothing at an address that opens nothing', async () => {
    const api = visiting(visitShown(), { [ROUTES.visit]: () => refused(404, 'products.visit_gone') });
    renderApp(PAGE, api);
    expect(await screen.findByRole('heading', { level: 1, name: 'There’s no booking here' })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe('There’s no booking here · Open Scheduler'));
  });
});
