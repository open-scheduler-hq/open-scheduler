/** People's test data (M10 spec §4): the Person type, people, locations, and an organization's answers for them. */
import { vi } from 'vitest';
import { createClients } from '../src/api/clients';
import { Connection } from '../src/api/connection';
import type { LocationOut, Person, ResourceTypeOut } from '../src/api/types';
import { pluginOut, resourceTypeOut } from './admin';
import { csvMessages, type fakeApi, type Handler, json, productsMessages, refused } from './fake-api';
import { apiFor, sessionOut } from './render';

export const PEOPLE = '/api/v1/plugins/products/people';
export const BERLIN = 'loc-berlin';
export const MUNICH = 'loc-munich';

/** The Person type as People makes it, with two teams, two job roles and two skills. */
export function personType(overrides: Partial<ResourceTypeOut> = {}): ResourceTypeOut {
  const options = (...labels: string[]) => labels.map((label) => ({ value: label.toLowerCase(), label }));
  const def = (key: string, label: string, type: string, more: Record<string, unknown> = {}) => ({
    key,
    label,
    description: null,
    type,
    required: false,
    options: null,
    multiple: false,
    private: false,
    unique: false,
    resource_type_ids: null,
    settings: {},
    ...more,
  });
  return resourceTypeOut({
    id: 'type-person',
    name: 'Person',
    external_id: 'products.person',
    field_defs: [
      def('email', 'Email', 'text', { unique: true, private: true }),
      def('team', 'Team', 'select', { options: options('Design', 'Sales') }),
      def('job_role', 'Job role', 'select', { options: options('Engineer', 'Manager') }),
      def('skills', 'Skills', 'select', { options: options('German', 'Python'), multiple: true }),
      def('manager', 'Manager', 'resource', { private: true, resource_type_ids: ['type-person'] }),
      def('location', 'Location', 'products.location'),
      def('joined', 'Joined', 'date', { private: true }),
      def('left', 'Left', 'date', { private: true }),
    ] as ResourceTypeOut['field_defs'],
    ...overrides,
  });
}

export function personOut(id: string, name: string, overrides: Partial<Person> = {}): Person {
  return {
    id,
    name,
    fields: { location: BERLIN },
    user_id: null,
    active_until: null,
    calendar_id: `cal-${id}`,
    location_id: BERLIN,
    weeks: null,
    former: false,
    link_conflict_user_id: null,
    email_differs: null,
    email_unverified: null,
    ...overrides,
  };
}

export function locationOut(id: string, name: string, overrides: Partial<LocationOut> = {}): LocationOut {
  const hours = [{ start: '09:00', end: '17:00' }];
  return {
    id,
    name,
    country: 'DE',
    region: 'BY',
    time_zone: 'Europe/Berlin',
    weeks: [{ from: null, days: { mon: hours, tue: hours, wed: hours, thu: hours, fri: hours, sat: [], sun: [] } }],
    days_off: [],
    position: 0,
    people: 0,
    ...overrides,
  };
}

export const LOCATIONS = [locationOut(BERLIN, 'Berlin'), locationOut(MUNICH, 'Munich', { position: 1 })];

export interface PeopleWorld {
  can?: string[];
  ready?: boolean;
  tenantAdmin?: boolean;
  people?: Person[];
  more?: Record<string, Handler>;
}

/** An organization `a` whose People answers `people` (one page) and `can`, with the type and the locations. */
export function peopleWorld(options: PeopleWorld = {}) {
  const people = options.people ?? [];
  return apiFor(sessionOut(), undefined, {
    'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/me': () =>
      json({ user: { id: 'u-alice', display_name: 'Alice', groups: [] }, tenant_admin: options.tenantAdmin === true }),
    'GET /api/v1/plugins': () =>
      json([
        pluginOut('csv', { builtin: true, messages: csvMessages() }),
        pluginOut('open-scheduler-products', { builtin: true, routes: true, messages: productsMessages() }),
      ]),
    'GET /api/v1/plugins/products/directory': () => json({ ready: options.ready ?? true, can: options.can ?? [] }),
    'GET /api/v1/resource-types': () => json({ items: [personType()], next_cursor: null }),
    'GET /api/v1/plugins/products/locations': () => json({ items: LOCATIONS }),
    'GET /api/v1/plugins/products/people': () => json({ items: people, next_cursor: null }),
    'GET /api/v1/plugins/products/people/{person_id}': (request) => {
      const found = people.find((person) => person.id === request.params.person_id);
      return found ? json(found) : refused(404, 'products.not_a_person');
    },
    'GET /api/v1/plugins/products/people/check': () => json({ ran_at: null, repaired: [] }),
    'GET /api/app/v1/organization/people-invitations': () => json({ items: [] }),
    ...(options.more ?? {}),
  });
}

/** The three clients over `api`, outside any page (`invitePeople` and other plain functions). */
export function clientsFor(api: ReturnType<typeof fakeApi>) {
  const events = {
    signedOut: vi.fn(),
    notMember: vi.fn(),
    noOrganization: vi.fn(),
    setupSecondFactor: vi.fn(),
    sessionStale: vi.fn(async () => false),
  };
  return createClients(new Connection(events, () => ({ pathname: '/o/a/people', search: '' })), api.fetch);
}
