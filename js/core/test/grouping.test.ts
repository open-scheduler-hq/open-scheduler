import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/api/client';
import type { FieldDef, Timeline } from '../src/api/types';
import { TimelineController } from '../src/timeline/controller';
import { filterFields } from '../src/timeline/filter';
import { groupingFields, groupRows, knownGrouping } from '../src/timeline/grouping';
import { type ResourceRow, toSchedulerData } from '../src/timeline/mapping';
import {
  blockedPeriod,
  DEVICE,
  fakeFetch,
  GROUP,
  jsonResponse,
  R1,
  R2,
  R3,
  R4,
  resourceType,
  timeline,
  WS,
} from './fixtures';

const noValue = (label: string) => `No ${label}`;

const department: FieldDef = {
  key: 'department',
  label: 'Department',
  type: 'select',
  required: false,
  options: [
    { value: 'office', label: 'Office' },
    { value: 'lab', label: 'Lab' },
    { value: 'home', label: 'Home' },
  ],
  private: false,
} as FieldDef;
const salary: FieldDef = { ...department, key: 'salary', label: 'Salary', private: true } as FieldDef;

/** The fixture's tree (Imaging → [Microscope 2, Microscope 1]; Ana → [Ben]) with departments. */
function read(): Timeline {
  const base = timeline();
  const values: Record<string, string> = { [R1]: 'lab', [R2]: 'office', [R3]: 'lab' };
  return {
    ...base,
    resource_types: [{ ...resourceType(DEVICE), field_defs: [department, salary] }],
    resources: base.resources.map((resource) => ({
      ...resource,
      fields: values[resource.id] ? { department: values[resource.id], salary: 'x' } : {},
    })),
  };
}

const outline = (rows: readonly ResourceRow[]): unknown[] =>
  rows.map((row) => (row.children ? [row.name, outline(row.children)] : row.name));

describe('groupRows (M5 spec §9)', () => {
  it('keeps the workspace tree for `tree`', () => {
    expect(outline(groupRows(read(), 'tree', noValue))).toEqual([
      ['Imaging', ['Microscope 2', 'Microscope 1']],
      ['Ana', ['Ben']],
    ]);
  });

  it('lists each resource once, by name, for `none`', () => {
    const rows = groupRows(read(), 'none', noValue);
    expect(outline(rows)).toEqual(['Ana', 'Ben', 'Microscope 1', 'Microscope 2']);
    expect(rows.every((row) => row.bookable && row.resourceId === row.id)).toBe(true);
  });

  it('makes one group per option in the field’s order, then "No <label>", without empty groups', () => {
    const rows = groupRows(read(), 'department', noValue);
    expect(outline(rows)).toEqual([
      ['Office', ['Microscope 2']],
      ['Lab', ['Ana', 'Microscope 1']],
      ['No Department', ['Ben']],
    ]);
    expect(rows.map((row) => [row.id, row.bookable, row.resourceId])).toEqual([
      ['group:department:office', false, null],
      ['group:department:lab', false, null],
      ['group:department:', false, null],
    ]);
  });

  it('shows a resource the tree holds twice once, and a value that isn’t an option as its own group', () => {
    const base = read();
    const twice: Timeline = {
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: 'n-r1-again',
          workspace_id: base.workspace.id,
          parent_id: null,
          resource_id: R1,
          label: null,
          position: 9,
        },
      ],
      resources: base.resources.map((r) => (r.id === R4 ? { ...r, fields: { department: 'attic' } } : r)),
    };
    expect(outline(groupRows(twice, 'department', noValue))).toEqual([
      ['Office', ['Microscope 2']],
      ['Lab', ['Ana', 'Microscope 1']],
      ['attic', ['Ben']],
    ]);
    expect(outline(groupRows(twice, 'none', noValue))).toEqual(['Ana', 'Ben', 'Microscope 1', 'Microscope 2']);
  });

  it('falls back to the tree for a key no field has, and for a private field', () => {
    const fields = filterFields(read());
    expect(knownGrouping('department', fields)).toBe('department');
    expect(knownGrouping('none', fields)).toBe('none');
    expect(knownGrouping('tree', fields)).toBe('tree');
    expect(knownGrouping('salary', fields)).toBe('tree');
    expect(knownGrouping('nope', fields)).toBe('tree');
  });

  it('doesn’t group by a multiple select or a principals field (M8 spec §2.2)', () => {
    const skills = { ...department, key: 'skills', label: 'Skills', multiple: true } as FieldDef;
    const who = { key: 'who', label: 'Who', type: 'principals', required: false, private: false } as FieldDef;
    const base = read();
    const listed: Timeline = {
      ...base,
      resource_types: [{ ...resourceType(DEVICE), field_defs: [department, skills, who] }],
      resources: base.resources.map((r) => ({
        ...r,
        fields: { ...r.fields, skills: ['lab'], who: [{ kind: 'user', id: 'u' }] },
      })),
    };
    expect(groupingFields(listed).map((field) => field.key)).toEqual(['department']);
    expect(outline(groupRows(listed, 'skills', noValue))).toEqual(outline(groupRows(listed, 'tree', noValue)));
    expect(outline(groupRows(listed, 'who', noValue))).toEqual(outline(groupRows(listed, 'tree', noValue)));
  });
});

describe('toSchedulerData with a grouping', () => {
  it('builds the grouping’s rows and keeps each resource’s ranges from the tree', () => {
    const closing = blockedPeriod({ node_ids: [GROUP] }); // on Imaging: both microscopes
    const base = { ...read(), blocked_periods: [closing] };
    const tree = toSchedulerData(base);
    const grouped = toSchedulerData(base, { groupBy: 'department', noValue });
    expect(outline(grouped.resources)[0]).toEqual(['Office', ['Microscope 2']]);
    expect(Object.keys(grouped.ranges).sort()).toEqual(Object.keys(tree.ranges).sort());
    expect(grouped.ranges[R1]).toEqual(tree.ranges[R1]);
    expect(grouped.ranges[R2]?.map((range) => range.kind)).toEqual(['blocked']);
    expect(toSchedulerData(base, { groupBy: 'unknown' }).resources).toEqual(tree.resources);
  });
});

describe('the controller’s grouping', () => {
  it('loads the rows of a grouping, and regroups the last read without asking again', async () => {
    const server = fakeFetch(() => jsonResponse(read()));
    const client = createApiClient({ baseUrl: 'https://example.test/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    expect(controller.rows('none', noValue)).toBeUndefined(); // nothing read yet
    const data = await controller.load(new Date('2026-12-14T00:00:00Z'), new Date('2026-12-15T00:00:00Z'), {
      groupBy: 'department',
      noValue,
    });
    expect(outline(data.resources).map((group) => (group as unknown[])[0])).toEqual(['Office', 'Lab', 'No Department']);
    expect(outline(controller.rows('none', noValue) ?? [])).toEqual(['Ana', 'Ben', 'Microscope 1', 'Microscope 2']);
    expect(server.requests).toHaveLength(1);
  });
});
