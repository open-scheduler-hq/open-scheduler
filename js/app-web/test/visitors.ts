/** The visitors' pages in the tests: what the server answers to a booking link and to a visitor's own page. */
import type { components } from '../src/api/products-schema';
import type { FakeRequest } from './fake-api';

type Schemas = components['schemas'];

export const LINK = 'linkCODE-1234567890_ab';
export const VISIT = 'visitCODE-1234567890_a';
export const CAMERA = '00000000-0000-7000-8000-0000000000c1';
const at = '/api/v1/plugins/products/visitors';

export const ROUTES = {
  link: `POST ${at}/link`,
  items: `POST ${at}/items`,
  times: `POST ${at}/times`,
  picture: `POST ${at}/picture`,
  ask: `POST ${at}/ask`,
  visit: `POST ${at}/visit`,
  confirm: `POST ${at}/visit/confirm`,
  cancel: `POST ${at}/visit/cancel`,
  forget: `POST ${at}/visit/forget`,
} as const;

export function linkShown(more: Partial<Schemas['LinkShown']> = {}): Schemas['LinkShown'] {
  return {
    organization: 'Acme',
    kind: 'item',
    name: 'Camera',
    category: 'Cameras',
    item_id: CAMERA,
    description: 'With a bag',
    place: ['Berlin', 'Studio'],
    picture: false,
    capacity: 1,
    time_zone: 'Europe/Berlin',
    today: '2027-03-15',
    last_day: null,
    shortest: 'PT30M',
    longest: 'PT240M',
    soonest: null,
    farthest: 'P30D',
    minute_step: 30,
    whole_days: false,
    needs_approval: true,
    by_email: true,
    privacy_url: null,
    ...more,
  };
}

export function freeItem(more: Partial<Schemas['FreeItem']> = {}): Schemas['FreeItem'] {
  return {
    item_id: CAMERA,
    name: 'Camera',
    description: null,
    place: [],
    picture: false,
    left: 1,
    capacity: 1,
    ...more,
  };
}

export function freeItems(more: Partial<Schemas['FreeItems']> = {}): Schemas['FreeItems'] {
  return { items: [freeItem()], issues: [], next_cursor: null, ...more };
}

export function visitShown(more: Partial<Schemas['VisitShown']> = {}): Schemas['VisitShown'] {
  return {
    organization: 'Acme',
    state: 'requested',
    item: 'Camera',
    place: ['Berlin'],
    start: '2027-03-22T09:00:00Z',
    end: '2027-03-22T10:00:00Z',
    amount: null,
    time_zone: 'Europe/Berlin',
    comment: null,
    handed_out: false,
    returned: false,
    overdue: false,
    can_cancel: true,
    can_confirm: false,
    forgetting: { now: 1, cancels: 1, later: 0 },
    leaving: false,
    name: 'Vera',
    email: 'vera@x.example',
    email_confirmed: true,
    note: null,
    asked_at: '2027-03-15T08:00:00Z',
    kept_until: '2027-04-21T10:00:00Z',
    book: `book#link=${LINK}`,
    privacy_url: null,
    ...more,
  };
}

/** The requests to one of the visitors' routes. */
export const sentTo = (requests: readonly FakeRequest[], route: string) =>
  requests.filter((request) => `${request.method} ${request.path}` === route);
