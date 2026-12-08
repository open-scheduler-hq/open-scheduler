/**
 * `RulesEditor` (part H2 plan, Task 4, decision 6, Review Focus 2): rows of the five kinds and their bodies, the
 * limit of 20, stored rules the editor can't show kept as read, an overlap rule's own type and gone types, the
 * refusals of the browser's own and the server's at their rows and bounds, and removing rows.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { type RuleIn, RulesEditor, rulesOf, sameRules } from '../src/admin/rules-editor';
import { ApiProblem } from '../src/api/problems';
import { Form } from '../src/ui/form';
import { problem } from './fake-api';
import { apiFor, renderTree, sessionOut } from './render';

const TYPES = [
  { id: 'bt-a', name: 'Lab booking' },
  { id: 'bt-b', name: 'Maintenance' },
];
const KINDS = [{ name: 'demo.max_per_day', plugin: 'demo' }];

let sent: RuleIn[] | null = null;

function Harness(props: { stored: RuleIn[]; self: string | null; refuse?: ApiProblem; disabled?: boolean }) {
  const known = new Set([...TYPES.map((type) => type.id), ...(props.self ? [props.self] : [])]);
  return (
    <Form
      submit="Save"
      onSubmit={async (data) => {
        sent = rulesOf(data, 'rules', props.stored, props.self, known);
        if (props.refuse) throw props.refuse;
      }}
    >
      <RulesEditor
        name="rules"
        defaultValue={props.stored}
        self={props.self}
        types={TYPES}
        ruleKinds={KINDS}
        disabled={props.disabled}
      />
    </Form>
  );
}

function show(stored: RuleIn[] = [], options: { self?: string | null; refuse?: ApiProblem; disabled?: boolean } = {}) {
  return renderTree(
    '/o/a/x',
    apiFor(sessionOut()),
    <Routes>
      <Route
        path="/o/:org/x"
        element={
          <Harness
            stored={stored}
            self={options.self === undefined ? 'bt-self' : options.self}
            refuse={options.refuse}
            disabled={options.disabled}
          />
        }
      />
    </Routes>,
  );
}

function row(n: number, kind: string) {
  return within(screen.getByRole('group', { name: `Rule ${n}: ${kind}` }));
}

function bound(n: number, kind: string, label: string) {
  return within(row(n, kind).getByRole('group', { name: label }));
}

function setBound(n: number, kind: string, label: string, amount: string, unit?: string) {
  const at = bound(n, kind, label);
  fireEvent.change(at.getByLabelText('Number'), { target: { value: amount } });
  if (unit) fireEvent.change(at.getByLabelText('Unit'), { target: { value: unit } });
}

function add(kind: string) {
  fireEvent.change(screen.getByLabelText('New rule'), { target: { value: kind } });
  fireEvent.click(screen.getByRole('button', { name: 'Add a rule' }));
}

async function save(): Promise<RuleIn[]> {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent).not.toBeNull());
  return sent ?? [];
}

async function refusal(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(document.querySelector('[aria-invalid="true"]')).not.toBeNull());
  expect(sent).toBeNull();
}

beforeEach(() => {
  sent = null;
});

describe('RulesEditor', () => {
  it('adds a length rule and sends its bounds as durations', async () => {
    show();
    await screen.findByRole('group', { name: 'Rules' });
    add('duration');
    setBound(1, 'Length', 'At least', '2', 'hours');
    setBound(1, 'Length', 'At most', '3', 'days');
    fireEvent.change(row(1, 'Length').getByLabelText('When it’s broken'), { target: { value: 'warn' } });
    expect(await save()).toEqual([{ kind: 'duration', min: 'PT2H', max: 'P3D', on_violation: 'warn' }]);
  });

  it('adds a notice rule with one bound', async () => {
    show();
    await screen.findByRole('group', { name: 'Rules' });
    add('notice');
    setBound(1, 'Notice', 'Book at least … ahead', '1', 'days');
    expect(await save()).toEqual([{ kind: 'notice', min: 'P1D', max: null, on_violation: 'reject' }]);
  });

  it('adds a working time rule for the start and end only', async () => {
    show();
    await screen.findByRole('group', { name: 'Rules' });
    add('working_time');
    fireEvent.change(row(1, 'Working time').getByLabelText('Applies to'), { target: { value: 'endpoints' } });
    expect(await save()).toEqual([{ kind: 'working_time', scope: 'endpoints', on_violation: 'reject' }]);
  });

  it('sends "This type" alone as an empty list, and its own id among other types', async () => {
    show();
    await screen.findByRole('group', { name: 'Rules' });
    add('overlap');
    add('overlap');
    expect((row(1, 'No overlap').getByLabelText('This type') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(row(2, 'No overlap').getByLabelText('Maintenance'));
    expect(await save()).toEqual([
      { kind: 'overlap', booking_type_ids: [], on_violation: 'reject' },
      { kind: 'overlap', booking_type_ids: ['bt-self', 'bt-b'], on_violation: 'reject' },
    ]);
  });

  it('sends another type alone without the own id, and refuses a row with none', async () => {
    show();
    await screen.findByRole('group', { name: 'Rules' });
    add('overlap');
    fireEvent.click(row(1, 'No overlap').getByLabelText('This type'));
    await refusal();
    expect(screen.getByRole('group', { name: 'Rule 1: No overlap' }).getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(row(1, 'No overlap').getByLabelText('Lab booking'));
    expect(await save()).toEqual([{ kind: 'overlap', booking_type_ids: ['bt-a'], on_violation: 'reject' }]);
  });

  it('offers a new type’s overlap row "This type" alone', async () => {
    show([], { self: null });
    await screen.findByRole('group', { name: 'Rules' });
    add('overlap');
    expect(row(1, 'No overlap').queryByLabelText('Lab booking')).toBeNull();
    expect(row(1, 'No overlap').getByText('Other types can be added once this type is saved.')).toBeTruthy();
    expect(await save()).toEqual([{ kind: 'overlap', booking_type_ids: [], on_violation: 'reject' }]);
  });

  it('adds a plugin’s rule with its settings as JSON', async () => {
    show();
    await screen.findByRole('group', { name: 'Rules' });
    add('plugin');
    fireEvent.change(row(1, 'Plugin rule').getByLabelText('Rule'), { target: { value: 'demo.max_per_day' } });
    fireEvent.change(row(1, 'Plugin rule').getByLabelText('Settings (JSON)'), { target: { value: '{"max": 3}' } });
    expect(await save()).toEqual([
      { kind: 'plugin', name: 'demo.max_per_day', params: { max: 3 }, on_violation: 'reject' },
    ]);
  });

  it('refuses settings that aren’t a JSON object at their field', async () => {
    show();
    await screen.findByRole('group', { name: 'Rules' });
    add('plugin');
    fireEvent.change(row(1, 'Plugin rule').getByLabelText('Settings (JSON)'), { target: { value: '[1]' } });
    await refusal();
    expect(row(1, 'Plugin rule').getByLabelText('Settings (JSON)').getAttribute('aria-invalid')).toBe('true');
  });

  it('turns off "Add a rule" at the library’s 20', async () => {
    const twenty: RuleIn[] = Array.from({ length: 20 }, () => ({ kind: 'duration', min: 'PT1H', max: null }));
    show(twenty);
    await screen.findByRole('group', { name: 'Rule 20: Length' });
    expect((screen.getByRole('button', { name: 'Add a rule' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('refuses a decimal at its bound, and a length with neither bound at its row', async () => {
    show();
    await screen.findByRole('group', { name: 'Rules' });
    add('duration');
    setBound(1, 'Length', 'At least', '1.5', 'hours');
    await refusal();
    expect(screen.getByRole('group', { name: 'At least' }).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Whole numbers only.')).toBeTruthy();
    setBound(1, 'Length', 'At least', '');
    await refusal();
    expect(screen.getByRole('group', { name: 'Rule 1: Length' }).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Give at least a minimum or a maximum.')).toBeTruthy();
  });

  it('puts the server’s shorter_than_min at that row’s "At most", with the focus', async () => {
    const refuse = new ApiProblem(
      problem(422, 'validation_failed', {
        errors: [{ code: 'value.invalid', path: ['rules', 1, 'max'], params: { reason: 'shorter_than_min' } }],
      }),
    );
    show(
      [
        { kind: 'notice', min: 'P1D', max: null, on_violation: 'reject' },
        { kind: 'duration', min: 'P2D', max: 'P1D', on_violation: 'reject' },
      ],
      { refuse },
    );
    await screen.findByRole('group', { name: 'Rule 2: Length' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const max = screen.getByRole('group', { name: 'Rule 2: Length' }).querySelector('[data-field="rules.1.max"]');
    await waitFor(() => expect(max?.getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement).toBe(max);
    expect(screen.getByText('The maximum must not be shorter than the minimum.')).toBeTruthy();
  });

  it('puts the server’s rule.unknown_kind at the plugin row’s rule', async () => {
    const refuse = new ApiProblem(
      problem(422, 'validation_failed', {
        errors: [{ code: 'rule.unknown_kind', path: ['rules', 0, 'name'], params: { name: 'demo.max_per_day' } }],
      }),
    );
    show([{ kind: 'plugin', name: 'demo.max_per_day', params: {}, on_violation: 'reject' }], { refuse });
    await screen.findByRole('group', { name: 'Rule 1: Plugin rule' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(row(1, 'Plugin rule').getByLabelText('Rule').getAttribute('aria-invalid')).toBe('true'));
  });

  it('removes rows, sending the rest as read', async () => {
    const stored: RuleIn[] = [
      { kind: 'notice', min: 'P1D', max: null },
      { kind: 'working_time', scope: 'entire' },
    ];
    show(stored);
    await screen.findByRole('group', { name: 'Rule 2: Working time' });
    fireEvent.click(row(1, 'Notice').getByRole('button', { name: 'Remove this rule' }));
    expect(await save()).toEqual([{ kind: 'working_time', scope: 'entire' }]);
  });
});

describe('stored rules the editor can’t show (Review Focus 2)', () => {
  const STORED: RuleIn[] = [
    { kind: 'duration', min: 'P1DT2H', max: 'P1M', on_violation: 'reject' },
    { kind: 'notice', min: 'P1Y', max: null },
    { kind: 'plugin', name: 'gone.rule', params: { a: 1 }, on_violation: 'warn' },
    { kind: 'overlap', booking_type_ids: ['bt-self', 'bt-gone'] },
  ];

  it('shows each in its own terms', async () => {
    show(STORED);
    await screen.findByRole('group', { name: 'Rule 4: No overlap' });
    const min = bound(1, 'Length', 'At least');
    expect((min.getByLabelText('Unit') as HTMLSelectElement).value).toBe('saved');
    expect(min.getByRole('option', { name: 'As saved: P1DT2H' })).toBeTruthy();
    // No empty number beside "As saved" (part H2 review): the stored value is the whole bound until a unit is chosen.
    expect(min.queryByRole('spinbutton')).toBeNull();
    fireEvent.change(min.getByLabelText('Unit'), { target: { value: 'hours' } });
    expect(min.getByRole('spinbutton', { name: 'Number' })).toBeTruthy();
    fireEvent.change(min.getByLabelText('Unit'), { target: { value: 'saved' } });
    expect((bound(1, 'Length', 'At most').getByLabelText('Number') as HTMLInputElement).value).toBe('1');
    expect((bound(1, 'Length', 'At most').getByLabelText('Unit') as HTMLSelectElement).value).toBe('months');
    expect((bound(2, 'Notice', 'Book at least … ahead').getByLabelText('Number') as HTMLInputElement).value).toBe('12');
    expect(row(3, 'Plugin rule').getByText('Its plugin is off; it’s kept as it is.')).toBeTruthy();
    expect(row(3, 'Plugin rule').queryByLabelText('Rule')).toBeNull();
    expect((row(4, 'No overlap').getByLabelText('This type') as HTMLInputElement).checked).toBe(true);
    expect(
      row(4, 'No overlap').getByText('It names 1 entry that no longer exists; saving a change to this list drops it.'),
    ).toBeTruthy();
  });

  it('sends them as read, except the overlap row’s gone id', async () => {
    show(STORED);
    await screen.findByRole('group', { name: 'Rule 4: No overlap' });
    expect(await save()).toEqual([STORED[0], STORED[1], STORED[2], { kind: 'overlap', booking_type_ids: ['bt-self'] }]);
  });

  it('keeps an "As saved" bound while another bound of the row changes', async () => {
    show(STORED);
    await screen.findByRole('group', { name: 'Rule 4: No overlap' });
    setBound(1, 'Length', 'At most', '2');
    const rules = await save();
    expect(rules[0]).toEqual({ kind: 'duration', min: 'P1DT2H', max: 'P2M', on_violation: 'reject' });
  });

  it('refuses an overlap row that dropping its gone types would leave empty', async () => {
    show([{ kind: 'overlap', booking_type_ids: ['bt-gone'] }]);
    await screen.findByRole('group', { name: 'Rule 1: No overlap' });
    expect((row(1, 'No overlap').getByLabelText('This type') as HTMLInputElement).checked).toBe(false);
    await refusal();
    expect(screen.getByRole('group', { name: 'Rule 1: No overlap' }).getAttribute('aria-invalid')).toBe('true');
  });

  it('turns everything off for someone who may only look', async () => {
    show(STORED, { disabled: true });
    await screen.findByRole('group', { name: 'Rule 4: No overlap' });
    expect((screen.getByRole('button', { name: 'Add a rule' }) as HTMLButtonElement).disabled).toBe(true);
    expect((row(4, 'No overlap').getByLabelText('This type') as HTMLInputElement).disabled).toBe(true);
    expect((row(1, 'Length').getByRole('button', { name: 'Remove this rule' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe('sameRules', () => {
  it('reads a missing setting as its default', () => {
    expect(
      sameRules([{ kind: 'notice', min: 'P1D' }], [{ kind: 'notice', min: 'P1D', max: null, on_violation: 'reject' }]),
    ).toBe(true);
    expect(sameRules([{ kind: 'overlap' }], [{ kind: 'overlap', booking_type_ids: [] }])).toBe(true);
    expect(sameRules([{ kind: 'notice', min: 'P1D' }], [{ kind: 'notice', min: 'P2D' }])).toBe(false);
    expect(sameRules([], [{ kind: 'working_time' }])).toBe(false);
  });
});
