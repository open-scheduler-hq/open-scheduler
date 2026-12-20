import { describe, expect, it } from 'vitest';
import { fakeApi, json, problem } from './fake-api';

describe('the fake API', () => {
  it('answers operations of both documents through their handlers', async () => {
    const api = fakeApi({
      'GET /api/app/v1/session': () => json({ csrf_token: 't' }),
      'GET /api/v1/bookings': (request) => json({ items: [], approvable: request.query.get('approvable') }),
      'POST /api/v1/bookings/{booking_id}/approve': (request) => json({ id: request.params.booking_id }),
    });
    expect(await (await api.fetch('http://app.test/api/app/v1/session')).json()).toEqual({ csrf_token: 't' });
    const list = await api.fetch('http://app.test/api/v1/bookings?approvable=true&include=allowed');
    expect(await list.json()).toEqual({ items: [], approvable: 'true' });
    const approved = await api.fetch('http://app.test/api/v1/bookings/b-1/approve', { method: 'POST' });
    expect(await approved.json()).toEqual({ id: 'b-1' });
    expect(api.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      'GET /api/app/v1/session',
      'GET /api/v1/bookings',
      'POST /api/v1/bookings/b-1/approve',
    ]);
  });

  it('refuses a handler for an operation no document has', () => {
    expect(() => fakeApi({ 'GET /api/app/v1/nope': () => json({}) })).toThrow(/no operation/);
    expect(() => fakeApi({ 'DELETE /api/app/v1/session': () => json({}) })).toThrow(/no operation/);
  });

  it('refuses a request no document has, and a query name the operation does not take', async () => {
    const api = fakeApi({ 'GET /api/v1/bookings': () => json({ items: [] }) });
    await expect(api.fetch('http://app.test/api/v1/nope')).rejects.toThrow(/no operation/);
    await expect(api.fetch('http://app.test/api/v1/bookings?approveable=true')).rejects.toThrow(/approveable/);
    await expect(api.fetch('http://app.test/api/app/v1/session')).rejects.toThrow(/no handler/);
  });

  it('makes problems of known codes only: the app’s and the library’s', () => {
    expect(problem(401, 'auth.required').code).toBe('auth.required');
    expect(problem(409, 'booking.conflict').code).toBe('booking.conflict');
    expect(() => problem(403, 'auth.nope')).toThrow(/auth\.nope/);
  });

  it('knows the products plugin’s routes and codes, not its permissions’ names', async () => {
    const api = fakeApi({ 'GET /api/v1/plugins/products/people/{person_id}': (r) => json({ id: r.params.person_id }) });
    expect(await (await api.fetch('http://app.test/api/v1/plugins/products/people/p-1')).json()).toEqual({ id: 'p-1' });
    expect(problem(409, 'products.people_not_ready').code).toBe('products.people_not_ready');
    expect(problem(409, 'products.location_last').code).toBe('products.location_last');
    expect(() => problem(403, 'products.permission.people_manage')).toThrow(/people_manage/);
  });

  it('makes a 422 of known item codes only (part G)', () => {
    const item = (code: string) => ({ code, path: ['body', 'name'], params: {} });
    expect(problem(422, 'validation_failed', { errors: [item('domain.invalid')] }).errors).toHaveLength(1);
    expect(() => problem(422, 'validation_failed', { errors: [item('name.nope')] })).toThrow(/name\.nope/);
  });
});
