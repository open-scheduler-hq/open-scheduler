import { describe, expect, it } from 'vitest';
import type { FieldDef, ResourceType, Timeline } from '../src/api/types';
import {
  cleanFilter,
  compileFilter,
  type FilterBooking,
  type FilterRow,
  filterFields,
  filterParts,
  isEmptyFilter,
} from '../src/timeline/filter';
import { toSchedulerData } from '../src/timeline/mapping';
import { B1, booking, DEVICE, R1, R3, resourceType, TYPE, timeline } from './fixtures';

const OTHER_TYPE = 'type-2';
const ME = 'alice';

function row(name: string, fields: Record<string, unknown> = {}): FilterRow {
  return { name, fields, bookable: true };
}

function mine(extra: Partial<FilterBooking> = {}): FilterBooking {
  return { kind: 'booking', bookingTypeId: TYPE, description: null, resourceUserIds: [null], ...extra };
}

const context = { userId: ME, textFields: new Set(['role']) };

describe('compileFilter (M5 spec §8.1)', () => {
  it('shows everything without a part in use', () => {
    const filter = compileFilter({}, context);
    expect(filter.active).toBe(false);
    expect(filter.rowShown(row('Anything'), [])).toBe(true);
    expect(filter.bookingShown(mine({ bookingTypeId: OTHER_TYPE }))).toBe(true);
  });

  it('matches a text in a row’s name or in a description on it, ignoring case and accents', () => {
    const filter = compileFilter({ text: 'equipe' }, context);
    expect(filter.active).toBe(true);
    expect(filter.rowShown(row('Équipe Nord'), [])).toBe(true);
    expect(filter.rowShown(row('Microscope'), [mine({ description: 'Für die ÉQUIPE' })])).toBe(true);
    expect(filter.rowShown(row('Microscope'), [mine({ description: 'Calibration' })])).toBe(false);
    expect(filter.rowShown(row('Microscope'), [])).toBe(false);
  });

  it('never finds a text in a block, which follows its row', () => {
    const filter = compileFilter({ text: 'busy' }, context);
    const block: FilterBooking = { kind: 'block', description: 'busy', resourceUserIds: [] };
    expect(filter.rowShown(row('Microscope'), [block])).toBe(false);
    expect(filter.bookingShown(block)).toBe(true);
  });

  it('finds a text only in the bookings the type filter keeps', () => {
    const filter = compileFilter({ text: 'service', bookingTypes: [TYPE] }, context);
    expect(filter.rowShown(row('Microscope'), [mine({ bookingTypeId: OTHER_TYPE, description: 'Service' })])).toBe(
      false,
    );
    expect(filter.rowShown(row('Microscope'), [mine({ description: 'Service' })])).toBe(true);
  });

  it('keeps rows whose field value is chosen, "" for rows without one, a text field by containment', () => {
    const filter = compileFilter({ fields: { department: ['engineering', ''] } }, context);
    expect(filter.rowShown(row('Alice', { department: 'engineering' }), [])).toBe(true);
    expect(filter.rowShown(row('Chris', { department: 'design' }), [])).toBe(false);
    expect(filter.rowShown(row('Open role', {}), [])).toBe(true);
    expect(filter.rowShown(row('Blank', { department: '' }), [])).toBe(true);
    const text = compileFilter({ fields: { role: ['Develop'] } }, context);
    expect(text.rowShown(row('Alice', { role: 'Backend developer' }), [])).toBe(true);
    expect(text.rowShown(row('Chris', { role: 'Designer' }), [])).toBe(false);
    expect(text.rowShown(row('Nobody'), [])).toBe(false);
    const list = compileFilter({ fields: { tags: ['b'] } }, context);
    expect(list.rowShown(row('Tagged', { tags: ['a', 'b'] }), [])).toBe(true);
    expect(list.rowShown(row('Other', { tags: ['a'] }), [])).toBe(false);
    const both = compileFilter({ fields: { department: ['engineering'], role: ['backend'] } }, context);
    expect(both.rowShown(row('Alice', { department: 'engineering', role: 'Backend developer' }), [])).toBe(true);
    expect(both.rowShown(row('Bob', { department: 'engineering', role: 'Frontend developer' }), [])).toBe(false);
  });

  it('hides bookings of the types left out, and none at all for an empty list', () => {
    const filter = compileFilter({ bookingTypes: [TYPE] }, context);
    expect(filter.bookingShown(mine())).toBe(true);
    expect(filter.bookingShown(mine({ bookingTypeId: OTHER_TYPE }))).toBe(false);
    expect(compileFilter({ bookingTypes: [] }, context).bookingShown(mine())).toBe(false);
    expect(filter.rowShown(row('Microscope'), [])).toBe(true); // a type alone doesn't hide rows
  });

  it('says whether rows are filtered at all: by text, a field or "Only mine", not by types alone', () => {
    expect(compileFilter({}, context).rowsActive).toBe(false);
    expect(compileFilter({ bookingTypes: [TYPE] }, context).rowsActive).toBe(false);
    expect(compileFilter({ text: ' ', fields: { department: [] } }, context).rowsActive).toBe(false);
    expect(compileFilter({ text: 'a' }, context).rowsActive).toBe(true);
    expect(compileFilter({ fields: { department: [''] } }, context).rowsActive).toBe(true);
    expect(compileFilter({ mine: true }, context).rowsActive).toBe(true);
  });

  it('keeps only the user’s bookings with "Only mine", and the rows they’re on', () => {
    const filter = compileFilter({ mine: true }, context);
    expect(filter.bookingShown(mine({ bookedFor: ME }))).toBe(true);
    expect(filter.bookingShown(mine({ createdBy: ME }))).toBe(true);
    expect(filter.bookingShown(mine({ resourceUserIds: [null, ME] }))).toBe(true);
    expect(filter.bookingShown(mine({ bookedFor: 'bob', createdBy: 'bob' }))).toBe(false);
    expect(filter.rowShown(row('Alice'), [mine({ bookedFor: ME })])).toBe(true);
    expect(filter.rowShown(row('Bob'), [mine({ bookedFor: 'bob' })])).toBe(false);
    const typed = compileFilter({ mine: true, bookingTypes: [OTHER_TYPE] }, context);
    expect(typed.rowShown(row('Alice'), [mine({ bookedFor: ME })])).toBe(false); // the type filter hides it
  });
});

describe('the filter’s parts', () => {
  it('counts each part in use, each field with values as one', () => {
    expect(filterParts({})).toBe(0);
    expect(filterParts({ text: '  ', fields: { department: [] }, mine: false })).toBe(0);
    expect(filterParts({ text: 'x', fields: { a: ['1'], b: ['2'], c: [] }, bookingTypes: [], mine: true })).toBe(5);
    expect(isEmptyFilter({ text: '' })).toBe(true);
    expect(isEmptyFilter({ mine: true })).toBe(false);
  });

  it('cleans a filter a page gave, dropping what isn’t one', () => {
    expect(cleanFilter({ text: 3, fields: { a: 'x' }, bookingTypes: [1], mine: 'yes', other: 1 })).toEqual({});
    expect(cleanFilter(null)).toEqual({});
    expect(cleanFilter('text')).toEqual({});
    expect(
      cleanFilter({
        text: 'Ali',
        fields: { department: ['engineering'], bad: [2], none: [] },
        bookingTypes: [],
        mine: true,
      }),
    ).toEqual({ text: 'Ali', fields: { department: ['engineering'] }, bookingTypes: [], mine: true });
    expect(cleanFilter({ mine: false, text: '' })).toEqual({});
  });
});

describe('filterFields', () => {
  const field = (key: string, extra: Partial<FieldDef> = {}): FieldDef =>
    ({
      key,
      label: key.toUpperCase(),
      type: 'select',
      required: false,
      options: [],
      private: false,
      ...extra,
    }) as FieldDef;
  const typed = (id: string, defs: FieldDef[]): ResourceType => ({ ...resourceType(id), field_defs: defs });

  function read(types: ResourceType[]): Timeline {
    const base = timeline();
    return {
      ...base,
      resource_types: types,
      resources: base.resources.map((resource) =>
        resource.id === R3 ? { ...resource, resource_type_id: 'person' } : resource,
      ),
    };
  }

  it('lists the non-private select fields of the tree’s types, a shared key once with every option', () => {
    const department = (options: string[]) =>
      field('department', { options: options.map((value) => ({ value, label: value.toUpperCase() })) });
    const fields = filterFields(
      read([
        typed(DEVICE, [department(['lab', 'office']), field('serial', { type: 'text' })]),
        typed('person', [department(['office', 'home']), field('salary', { private: true }), field('floor')]),
        typed('unused', [field('unused')]),
      ]),
    );
    expect(fields).toEqual([
      {
        key: 'department',
        label: 'DEPARTMENT',
        options: [
          { value: 'lab', label: 'LAB' },
          { value: 'office', label: 'OFFICE' },
          { value: 'home', label: 'HOME' },
        ],
      },
      { key: 'floor', label: 'FLOOR', options: [] },
    ]);
  });
});

describe('principals and multiple selects (M8 spec §2.1, §2.2)', () => {
  const principals: FieldDef = {
    key: 'who',
    label: 'Who',
    type: 'principals',
    required: false,
    private: false,
  } as FieldDef;
  const skills: FieldDef = {
    key: 'skills',
    label: 'Skills',
    type: 'select',
    multiple: true,
    required: false,
    private: false,
    options: [
      { value: 'py', label: 'Python' },
      { value: 'go', label: 'Go' },
    ],
  } as FieldDef;

  function read(): Timeline {
    const base = timeline();
    return {
      ...base,
      resource_types: [
        { ...resourceType(DEVICE), field_defs: [principals, skills, { ...principals, key: 'secret', private: true }] },
      ],
      resources: base.resources.map((resource, index) =>
        index === 0
          ? {
              ...resource,
              fields: {
                who: [
                  { kind: 'user', id: 'u1' },
                  { kind: 'group', id: 'g1' },
                ],
                skills: ['py'],
              },
            }
          : { ...resource, fields: { who: [{ kind: 'user', id: 'u2' }], skills: 'oops' } },
      ),
      users: [{ id: 'u1', display_name: 'Ulla' }],
      groups: [{ id: 'g1', name: 'Imaging' }],
    };
  }

  it('offers a non-private principals field with its values, named, and a multiple select’s options', () => {
    const fields = filterFields(read());
    expect(fields.map((f) => f.key)).toEqual(['who', 'skills']);
    expect(fields[0]?.options).toEqual([
      { value: 'group:g1', label: 'Imaging' },
      { value: 'user:u1', label: 'Ulla' },
      { value: 'user:u2', label: 'u2' },
    ]);
    expect(fields[1]?.options.map((o) => o.value)).toEqual(['py', 'go']);
  });

  it('matches a principal key and any option of a list, and a wrong shape matches nothing', () => {
    const compiled = (fields: Record<string, string[]>) =>
      compileFilter({ fields }, { userId: ME, textFields: new Set() });
    const row = (fields: Record<string, unknown>) => ({ name: 'R', fields, bookable: true });
    const who = {
      who: [
        { kind: 'user', id: 'u1' },
        { kind: 'group', id: 'g1' },
      ],
    };
    expect(compiled({ who: ['group:g1'] }).rowShown(row(who), [])).toBe(true);
    expect(compiled({ who: ['user:u2'] }).rowShown(row(who), [])).toBe(false);
    expect(compiled({ skills: ['go'] }).rowShown(row({ skills: ['py', 'go'] }), [])).toBe(true);
    expect(compiled({ who: ['user:u1'] }).rowShown(row({ who: 42 }), [])).toBe(false);
    expect(compiled({ who: ['user:u1'] }).rowShown(row({ who: [null, { kind: 'user' }] }), [])).toBe(false);
  });
});

describe('the rows and bookings carry what the filter reads', () => {
  it('maps fields, user, booked_for and created_by', () => {
    const base = timeline();
    const data = toSchedulerData({
      ...base,
      resources: base.resources.map((resource) =>
        resource.id === R1 ? { ...resource, fields: { department: 'lab' }, user_id: 'bob' } : resource,
      ),
      bookings: [booking({ booked_for: 'bob', created_by: ME })],
    });
    const microscope = data.resources.flatMap((r) => [r, ...(r.children ?? [])]).find((r) => r.id === R1);
    expect([microscope?.fields, microscope?.userId]).toEqual([{ department: 'lab' }, 'bob']);
    const group = data.resources.find((r) => r.resourceId === null);
    expect([group?.fields, group?.userId]).toEqual([{}, null]);
    const event = data.events.find((e) => e.id === B1);
    expect([event?.bookedFor, event?.createdBy]).toEqual(['bob', ME]);
  });
});
