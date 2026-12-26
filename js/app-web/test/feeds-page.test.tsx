/**
 * The calendar feeds among the person's settings: what a feed is for, and the way to the calendars it is made in, as
 * far as the person sees them.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { pluginOut, workspaceOut } from './admin';
import { type Handler, json, productsMessages } from './fake-api';
import { LEAVE_SPACE, type LeaveWorld, leaveWorld } from './leave';
import { renderApp } from './render';
import { productOut } from './shelf';

const FEEDS = '/o/a/settings/panels/ics.feeds';
const FEED = {
  id: 'f-1',
  name: 'My calendar',
  workspace_ids: [],
  resource_ids: [],
  mine: true,
  details: false,
  last_fetched_at: null,
  created_at: '2026-12-01T10:00:00Z',
};

function world(feeds: unknown[], options: LeaveWorld = {}, more: Record<string, Handler> = {}) {
  return leaveWorld({
    ...options,
    more: {
      'GET /api/v1/plugins': () =>
        json([
          pluginOut('ics', { builtin: true }),
          pluginOut('open-scheduler-products', { builtin: true, routes: true, messages: productsMessages() }),
        ]),
      'GET /api/v1/plugins/ics/feeds': () => json({ items: feeds, next_cursor: null }),
      ...more,
    },
  });
}

const places = async () =>
  within(await screen.findByRole('list', { name: 'Make a feed in' }))
    .getAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')]);

describe('the calendar feeds’ page', () => {
  it('says what a feed is for and where to make one, with the way there', async () => {
    renderApp(FEEDS, world([]));
    expect(await screen.findByText(/^No calendar feeds yet\. Make one with “Subscribe”/)).toBeTruthy();
    expect(screen.getByText(/another calendar app, such as Google Calendar/)).toBeTruthy();
    expect(await places()).toEqual([['Leave: Team calendar', '/o/a/leave/calendar']]);
  });

  it('keeps the way beside the feeds there are, and leads to the workspaces of no product too', async () => {
    const workspaces = () =>
      json({ items: [LEAVE_SPACE, workspaceOut('w-own', 'On call')], next_cursor: null, actions: {} });
    renderApp(FEEDS, world([FEED], {}, { 'GET /api/v1/workspaces': workspaces }));
    expect(await screen.findByText('My calendar')).toBeTruthy();
    expect(await places()).toEqual([
      ['Leave: Team calendar', '/o/a/leave/calendar'],
      ['On call', '/o/a/w/w-own'],
    ]);
  });

  it('leads to Rooms and to My bookings where Equipment & rooms is all there is', async () => {
    const page = (id: string) => ({
      id,
      label: `products.equipment.page.${id}`,
      icon: 'calendar',
      permissions: [],
      delivery: { kind: 'builtin', page: `equipment.${id}` },
    });
    const equipment = productOut('products.equipment', 'products.equipment.name', {
      pages: [page('home'), page('calendar'), page('bookings')],
      home: 'home',
    });
    renderApp(FEEDS, world([], {}, { 'GET /api/app/v1/products': () => json([equipment]) }));
    expect(await places()).toEqual([
      ['Equipment & rooms: Rooms', '/o/a/equipment/calendar'],
      ['Equipment & rooms: My bookings', '/o/a/equipment/bookings'],
    ]);
  });

  it('names no place where there is none', async () => {
    const none = {
      'GET /api/app/v1/products': () => json([]),
      'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
    };
    renderApp(FEEDS, world([], {}, none));
    expect(await screen.findByText(/^No calendar feeds yet/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Make a feed in')).toBeNull());
  });

  it('says it in German', async () => {
    renderApp(FEEDS, world([], { language: 'de' }));
    expect(await screen.findByText(/^Noch keine Kalender-Feeds\./)).toBeTruthy();
    expect(screen.getByText(/^Mit einem Feed zeigt eine andere Kalender-App/)).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Feed anlegen in' })).toBeTruthy();
  });

  it('names a product without its texts by neutral words, never by their codes', async () => {
    const page = { id: 'plan', label: 'shelf.desks.plan', icon: 'grid', permissions: [] };
    const desks = productOut('shelf.desks', 'shelf.desks.name', {
      pages: [{ ...page, delivery: { kind: 'generic', view: 'timeline' } }],
      home: 'plan',
    });
    renderApp(FEEDS, world([], {}, { 'GET /api/app/v1/products': () => json([desks]) }));
    expect((await places()).map(([text]) => text)).toEqual(['Product: Page']);
    expect(document.body.textContent).not.toContain('shelf.');
  });
});
