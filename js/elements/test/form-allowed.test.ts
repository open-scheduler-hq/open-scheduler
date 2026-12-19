/**
 * The form marks the resources a type's `allowed_users` rules, and plugin rules (M10 spec §3.8), would refuse the
 * booking's user (M8 spec §2.5): it reads `allowed-resources` for the chosen type and user, again when either changes,
 * never disables a resource, and marks nothing when the read fails.
 */
import { describe, expect, it } from 'vitest';
import { FormModel } from '../src/form/model';
import { refusalText } from '../src/form/resources';
import { ANA, fakeController, formRead, json, LAB, LEAVE, SCOPE, WS } from './form-fixtures';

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
});
