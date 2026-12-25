/**
 * The form marks the resources a type's `allowed_users` rules, and plugin rules (M10 spec §3.8), would refuse the
 * booking's user (M8 spec §2.5): it reads `allowed-resources` for the chosen type and user, again when either changes,
 * never disables a resource, and marks nothing when the read fails.
 */

import type { Timeline } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { type FormInit, FormModel } from '../src/form/model';
import { refusalText } from '../src/form/resources';
import { ANA, BEN, fakeController, formRead, json, LAB, LASER, LEAVE, SCOPE, WS } from './form-fixtures';

const NOW = () => new Date('2027-01-18T07:12:00Z');
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function read() {
  const base = formRead({ actions: ['book', 'book_others'] });
  return {
    ...base,
    booking_types: base.booking_types.map((type) =>
      type.id === LAB
        ? {
            ...type,
            rules: [
              {
                kind: 'allowed_users' as const,
                field: 'qualified',
                if_empty: 'anyone' as const,
                on_violation: 'reject' as const,
              },
            ],
          }
        : type,
    ),
  };
}

function serving(refused: (type: string, user: string) => unknown, failing = false) {
  return fakeController((request) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith(`/workspaces/${WS}/allowed-resources`)) {
      if (failing) return json({ status: 500, title: 'x', code: 'internal', detail: 'x', params: {} }, 500);
      return json(refused(url.searchParams.get('booking_type_id') ?? '', url.searchParams.get('user') ?? ''));
    }
    return json({ status: 404, title: 'Not found', code: 'not_found', detail: 'x', params: {} }, 404);
  });
}

const refusing = (reject: boolean) => (type: string, user: string) => ({
  refused: type === LAB && user !== 'ana' ? [{ resource_id: SCOPE, rule_index: 0, reject, overridable: true }] : [],
});

describe('the form’s allowed resources', () => {
  it('reads them for the type and the user, and again when either changes', async () => {
    const { controller, requests } = serving(refusing(true));
    const model = new FormModel({ controller, timeline: read(), init: { bookingTypeId: LAB }, now: NOW });
    await model.load();
    await flush();
    expect([...model.refused]).toEqual([[SCOPE, true]]);
    const asked = () =>
      requests
        .map((r) => new URL(r.url))
        .filter((u) => u.pathname.endsWith('/allowed-resources'))
        .map((u) => [u.searchParams.get('booking_type_id'), u.searchParams.get('user')]);
    expect(asked()).toEqual([[LAB, 'alice']]);
    model.setBookedFor('ana');
    await flush();
    expect([...model.refused]).toEqual([]);
    model.setResources([ANA]); // the type and the user stay: no read
    model.setType(LEAVE); // a type without the rule: nothing to read
    await flush();
    expect(asked()).toEqual([
      [LAB, 'alice'],
      [LAB, 'ana'],
    ]);
    expect(model.refused.size).toBe(0);
  });

  it('marks a resource refused when any of its rules rejects, whatever order the rules come in', async () => {
    const both = () => ({
      refused: [
        { resource_id: SCOPE, rule_index: 0, reject: true, overridable: true },
        { resource_id: SCOPE, rule_index: 1, reject: false, overridable: true },
      ],
    });
    const { controller } = serving(both);
    const model = new FormModel({ controller, timeline: read(), init: { bookingTypeId: LAB }, now: NOW });
    await model.load();
    await flush();
    expect(model.refused.get(SCOPE)).toBe(true);
  });

  it('reads them for a type whose only rule is a plugin’s (M10 spec §3.8)', async () => {
    const base = read();
    const timeline = {
      ...base,
      booking_types: base.booking_types.map((type) =>
        type.id === LAB
          ? {
              ...type,
              rules: [
                {
                  kind: 'plugin' as const,
                  name: 'passes.needs_pass',
                  params: {},
                  on_violation: 'reject' as const,
                },
              ],
            }
          : type,
      ),
    };
    const { controller } = serving(refusing(true));
    const model = new FormModel({ controller, timeline, init: { bookingTypeId: LAB }, now: NOW });
    await model.load();
    await flush();
    expect([...model.refused]).toEqual([[SCOPE, true]]);
  });

  it('marks nothing when the read fails', async () => {
    const { controller } = serving(refusing(true), true);
    const model = new FormModel({ controller, timeline: read(), init: { bookingTypeId: LAB }, now: NOW });
    await model.load();
    await flush();
    expect(model.refused.size).toBe(0);
  });

  it('says why: a rejecting rule can’t book, a warning one will warn', () => {
    expect(refusalText(true)).toBe('ui.form.refused_reject');
    expect(refusalText(false)).toBe('ui.form.refused_warn');
    expect(refusalText(undefined)).toBeUndefined();
  });

  describe('the type a new booking starts with', () => {
    const askedTypes = (requests: Request[]) =>
      requests
        .map((r) => new URL(r.url))
        .filter((u) => u.pathname.endsWith('/allowed-resources'))
        .map((u) => u.searchParams.get('booking_type_id'));
    const started = async (served: ReturnType<typeof serving>, init: FormInit, timeline: Timeline = read()) => {
      const model = new FormModel({ controller: served.controller, timeline, init, now: NOW });
      await model.load();
      await flush();
      return model;
    };

    it('is the first one the user may book the resource with, and is asked about once', async () => {
      const served = serving(refusing(true));
      const model = await started(served, { resources: [{ resourceId: SCOPE }] });
      expect(model.draft).toMatchObject({ bookingTypeId: LEAVE, resources: [{ resourceId: SCOPE, amount: 100 }] });
      expect(model.refused.size).toBe(0);
      expect(askedTypes(served.requests)).toEqual([LAB]);
    });

    it('is the first type when its rules refuse other resources, only warn, or the read fails', async () => {
      const laser = serving(refusing(true));
      expect((await started(laser, { resources: [{ resourceId: LASER }] })).draft.bookingTypeId).toBe(LAB);
      expect(askedTypes(laser.requests)).toEqual([LAB]);
      const warned = await started(serving(refusing(false)), { resources: [{ resourceId: SCOPE }] });
      expect(warned.draft.bookingTypeId).toBe(LAB);
      expect([...warned.refused]).toEqual([[SCOPE, false]]);
      const failed = await started(serving(refusing(true), true), { resources: [{ resourceId: SCOPE }] });
      expect(failed.draft.bookingTypeId).toBe(LAB);
    });

    it('is the one the host names, refused or not', async () => {
      const model = await started(serving(refusing(true)), {
        bookingTypeId: LAB,
        resources: [{ resourceId: SCOPE }],
      });
      expect(model.draft.bookingTypeId).toBe(LAB);
      expect([...model.refused]).toEqual([[SCOPE, true]]);
    });

    it('is one that leaves something to book when no resource is given', async () => {
      const everything = () => ({
        refused: [SCOPE, LASER, ANA, BEN].map((id) => ({
          resource_id: id,
          rule_index: 0,
          reject: true,
          overridable: true,
        })),
      });
      expect((await started(serving(everything), {})).draft.bookingTypeId).toBe(LEAVE);
      expect((await started(serving(refusing(true)), {})).draft.bookingTypeId).toBe(LAB);
    });

    it('is one that takes the resource’s type', async () => {
      const base = formRead();
      const types = base.booking_types.map((type) =>
        type.id === LAB ? { ...type, resource_type_ids: ['person'] } : type,
      );
      const timeline = { ...base, booking_types: types };
      const scope = await started(serving(refusing(true)), { resources: [{ resourceId: SCOPE }] }, timeline);
      expect(scope.draft.bookingTypeId).toBe(LEAVE);
      const ana = await started(serving(refusing(true)), { resources: [{ resourceId: ANA }] }, timeline);
      expect(ana.draft.bookingTypeId).toBe(LAB);
    });

    it('stays the first when none can be booked', async () => {
      const base = read();
      const timeline = { ...base, booking_types: base.booking_types.filter((type) => type.id === LAB) };
      const model = await started(serving(refusing(true)), { resources: [{ resourceId: SCOPE }] }, timeline);
      expect(model.draft.bookingTypeId).toBe(LAB);
      expect([...model.refused]).toEqual([[SCOPE, true]]);
    });

    it('is asked about once each when none can be booked, and the first one’s answer is kept', async () => {
      const base = read();
      const rules = base.booking_types.find((type) => type.id === LAB)?.rules ?? [];
      const timeline = { ...base, booking_types: base.booking_types.map((type) => ({ ...type, rules })) };
      const served = serving(() => ({
        refused: [{ resource_id: SCOPE, rule_index: 0, reject: true, overridable: true }],
      }));
      const model = await started(served, { resources: [{ resourceId: SCOPE }] }, timeline);
      expect(model.draft.bookingTypeId).toBe(LAB);
      expect([...model.refused]).toEqual([[SCOPE, true]]);
      const asked = askedTypes(served.requests);
      expect(asked).toEqual([...new Set(asked)]);
      expect(asked.length).toBeGreaterThan(1);
    });
  });
});
