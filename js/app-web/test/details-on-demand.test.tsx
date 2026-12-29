/**
 * The details of a booking, a series or an item, pressed before the script that draws them is here
 * (pages/details-over.tsx): the dialog stands at once, once, and says so when they can't come.
 */
import { createRegistry } from '@open-scheduler/core';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BrowserRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { PAGES } from '../src/pages/pages';
import { page, series } from './bookings';
import { equipmentBooking, equipmentWorld } from './equipment';
import { type fakeApi, json } from './fake-api';
import { heldPart } from './held-part';
import { statusOut } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const BOOKED = equipmentBooking({ id: 'b-1', description: 'Calibration' });

let part: ReturnType<typeof heldPart>;
beforeEach(() => {
  part = heldPart(PAGES);
});
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const world = () =>
  equipmentWorld({
    more: {
      'GET /api/app/v1/status': () => json(statusOut()),
      'GET /api/v1/bookings': () => json(page([BOOKED], null, { allowed: { 'b-1': ['cancel'] }, users: [] })),
      'GET /api/v1/bookings/{booking_id}': () => json(BOOKED),
      'GET /api/v1/bookings/{booking_id}/history': () => json(page([])),
      'GET /api/v1/series/{series_id}': () => json(series({ allowed: ['cancel'] })),
    },
  });

/** Equipment's My bookings, a page of another part of the app, at its own address or with `query`. */
function show(query = '', api: ReturnType<typeof fakeApi> = world()) {
  window.history.replaceState(null, '', '/before');
  window.history.pushState(null, '', `/o/a/equipment/bookings${query}`);
  render(
    <BrowserRouter>
      <App fetchImpl={api.fetch} plugins={{ registry: createRegistry() }} />
    </BrowserRouter>,
  );
}

/** The booking's line in the list, once that is read. */
const line = () =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>('main a[href*="booking="]');
    if (!found) throw new Error('no link to the booking');
    return found;
  });

/** Presses the booking in the list, and gives the dialog that stands then, and the link. */
async function pressed() {
  show();
  const link = await line();
  link.focus();
  fireEvent.click(link);
  return { link, dialog: screen.getByRole('dialog') };
}

const loading = (dialog: HTMLElement) => dialog.querySelector('[aria-busy="true"]');
const FAILED = /^This couldn’t be loaded/;

describe('details pressed before their script is here', () => {
  it('stand at once and say that they are loading, then the same dialog has them', async () => {
    const { dialog } = await pressed();
    expect(within(dialog).getByRole('heading', { level: 2, name: 'Booking' })).toBeTruthy();
    expect(loading(dialog)).toBeTruthy();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await part.arrives();
    expect(await screen.findByText('Calibration')).toBeTruthy();
    const dialogs = screen.getAllByRole('dialog');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]?.contains(document.activeElement)).toBe(true);
  });

  it('close meanwhile, and stay closed when it comes; the focus is back on what was pressed', async () => {
    const { link, dialog } = await pressed();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(link);
    await part.arrives();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('give the focus back to what was pressed also when they close after it came', async () => {
    const { link } = await pressed();
    await part.arrives();
    await screen.findByText('Calibration');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(link);
  });

  it('leave the focus on “Close” when it is there already', async () => {
    const { dialog } = await pressed();
    within(dialog).getByRole('button', { name: 'Close' }).focus();
    await part.arrives();
    await screen.findByText('Calibration');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it.each([
    ['?series=s-1', 'Series'],
    ['?resource=r-microscope', 'Details'],
  ])('are named by what they are of: %s', async (query, name) => {
    show(query);
    const dialog = await screen.findByRole('dialog', { name });
    expect(loading(dialog)).toBeTruthy();
  });
});

describe('details whose script can’t come', () => {
  it('say so in the dialog, and “Try again” asks once more', async () => {
    const { dialog } = await pressed();
    const before = part.asked();
    await part.fails();
    expect(within(dialog).getByText(FAILED)).toBeTruthy();
    expect(loading(dialog)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(part.asked()).toBe(before + 1));
    await part.arrives();
    expect(await screen.findByText('Calibration')).toBeTruthy();
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it('load the app anew when only they are gone, since the server was updated: at the same address', async () => {
    const { dialog } = await pressed();
    const address = window.location;
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload });
    await part.fails();
    expect(reload).not.toHaveBeenCalled(); // never by itself
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await part.fails();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(address.search).toBe('?booking=b-1');
  });
});

describe('their script', () => {
  it('comes ahead of a press, once the page stands, and nothing says so', async () => {
    show();
    await screen.findByRole('heading', { level: 1, name: 'My bookings' });
    await waitFor(() => expect(part.asked()).toBe(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    await part.arrives();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is asked for again by a press when it couldn’t come ahead of one', async () => {
    show();
    await waitFor(() => expect(part.asked()).toBe(1));
    await part.fails();
    expect(screen.queryByText(FAILED)).toBeNull();
    fireEvent.click(await line());
    expect(loading(screen.getByRole('dialog'))).toBeTruthy();
    await waitFor(() => expect(part.asked()).toBe(2));
    await act(async () => part.arrives());
    expect(await screen.findByText('Calibration')).toBeTruthy();
  });
});
