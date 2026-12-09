/**
 * The webhook form's events and workspaces (part H1 plan, Task 9, decision 10): patterns read back to the same
 * checkboxes and come back out the same; a kind's "All events" stands for its actions; names the app doesn't know show
 * as they are; nothing chosen is refused at the picker; saved workspaces the admin can't see stay (Review Focus 2).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { EventPicker, patternsOf } from '../src/admin/event-picker';
import { WorkspacePicker, workspaceIdsOf } from '../src/admin/workspace-picker';
import { appMessages } from '../src/i18n';
import { Form } from '../src/ui/form';
import { apiFor, renderTree, sessionOut } from './render';

const TYPES = [
  { kind: 'resource', actions: ['created', 'updated', 'deleted'] },
  { kind: 'booking', actions: ['created', 'updated', 'deleted', 'approved', 'declined', 'cancelled'] },
];
const SEEN = [
  { id: 'w-team', name: 'Team' },
  { id: 'w-lab', name: 'Lab' },
];

let events: string[] | null = null;
let workspaces: string[] | null = null;

function Harness(props: { events: string[]; workspaces: string[] }) {
  return (
    <Form
      submit="Save"
      onSubmit={async (data) => {
        events = null;
        workspaces = null;
        events = patternsOf(data);
        workspaces = workspaceIdsOf(data, 'workspace_ids');
      }}
    >
      <EventPicker types={TYPES} defaultValue={props.events} />
      <WorkspacePicker name="workspace_ids" workspaces={SEEN} defaultValue={props.workspaces} />
    </Form>
  );
}

function show(stored: { events?: string[]; workspaces?: string[] } = {}) {
  return renderTree(
    '/o/a/x',
    apiFor(sessionOut()),
    <Routes>
      <Route path="/o/:org/x" element={<Harness events={stored.events ?? []} workspaces={stored.workspaces ?? []} />} />
    </Routes>,
  );
}

function kind(name: string) {
  return within(screen.getByRole('group', { name }));
}

function checked(element: HTMLElement): boolean {
  return (element as HTMLInputElement).checked;
}

function disabled(element: HTMLElement): boolean {
  return (element as HTMLInputElement).disabled;
}

async function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(events !== null || screen.queryByRole('alert') !== null || invalid()).toBe(true));
}

function invalid(): boolean {
  return document.querySelector('[aria-invalid="true"]') !== null;
}

beforeEach(() => {
  events = null;
  workspaces = null;
});

describe('the events a webhook sends', () => {
  it('reads every event back as “Every event”, its kinds off, and sends it alone', async () => {
    show({ events: ['*'], workspaces: [] });
    const every = await screen.findByLabelText('Every event');
    expect(checked(every)).toBe(true);
    expect(disabled(kind('Bookings').getByLabelText('All events'))).toBe(true);
    await save();
    expect(events).toEqual(['*']);
  });

  it('reads a kind’s “All events” and single actions back, and sends them the same', async () => {
    show({ events: ['booking.*', 'resource.created'], workspaces: [] });
    const all =
      (await screen.findByRole('group', { name: 'Bookings' })) && kind('Bookings').getByLabelText('All events');
    expect(checked(all)).toBe(true);
    expect(disabled(kind('Bookings').getByLabelText('Approved'))).toBe(true);
    expect(checked(kind('Resources').getByLabelText('Created'))).toBe(true);
    expect(checked(kind('Resources').getByLabelText('Changed'))).toBe(false);
    await save();
    expect(events).toEqual(['booking.*', 'resource.created']);
  });

  it('turns a kind’s actions off while “All events” is checked', async () => {
    show({ events: ['resource.created'], workspaces: [] });
    await screen.findByLabelText('Every event');
    fireEvent.click(kind('Resources').getByLabelText('All events'));
    expect(disabled(kind('Resources').getByLabelText('Created'))).toBe(true);
    await save();
    expect(events).toEqual(['resource.*']);
  });

  it('shows a kind or an action the app has no name for as it is, and keeps it', async () => {
    show({ events: ['gadget.created', 'booking.archived', 'lab.*'], workspaces: [] });
    await screen.findByLabelText('Every event');
    expect(checked(kind('gadget').getByLabelText('Created'))).toBe(true);
    expect(checked(kind('Bookings').getByLabelText('archived'))).toBe(true);
    expect(checked(kind('lab').getByLabelText('All events'))).toBe(true);
    await save();
    expect(events).toEqual(['booking.archived', 'gadget.created', 'lab.*']);
  });

  it('names the approval events of M8 part B in both languages', () => {
    for (const [code, english] of [
      ['app.events.kind.approval_substitute', 'Approval substitutes'],
      ['app.events.action.stage_approved', 'Approved at a stage'],
    ] as const) {
      expect(appMessages.en[code as keyof typeof appMessages.en]).toBe(english);
      expect(appMessages.de[code as keyof typeof appMessages.de]).toBeTruthy();
    }
  });

  it('refuses no events at all at the picker', async () => {
    show();
    await screen.findByLabelText('Every event');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const picker = await screen.findByRole('group', { name: 'Events' });
    await waitFor(() => expect(picker.getAttribute('aria-invalid')).toBe('true'));
    expect(within(picker).getByText('Choose the events to send, or every event.')).toBeTruthy();
    expect(events).toBeNull();
  });
});

describe('the workspaces a webhook reaches', () => {
  it('sends none for every workspace', async () => {
    show({ events: ['*'], workspaces: [] });
    expect(checked(await screen.findByLabelText('Every workspace'))).toBe(true);
    expect(
      screen.getByText(
        'A webhook limited to workspaces gets no organization-wide events, such as changes to resources.',
      ),
    ).toBeTruthy();
    await save();
    expect(workspaces).toEqual([]);
  });

  it('keeps a saved workspace the admin can’t see, or that’s gone, until it’s unchecked', async () => {
    show({ events: ['*'], workspaces: ['w-lab', 'w-hidden'] });
    expect(checked(await screen.findByLabelText('Chosen workspaces'))).toBe(true);
    expect(checked(screen.getByLabelText('Lab'))).toBe(true);
    expect(checked(screen.getByLabelText('Team'))).toBe(false);
    const hidden = screen.getByLabelText('A workspace you can’t see or that’s gone');
    expect(checked(hidden)).toBe(true);
    await save();
    expect(workspaces).toEqual(['w-lab', 'w-hidden']);
    fireEvent.click(hidden);
    await save();
    expect(workspaces).toEqual(['w-lab']);
  });

  it('refuses chosen workspaces with none checked, never sending every workspace', async () => {
    show({ events: ['*'], workspaces: ['w-lab'] });
    fireEvent.click(await screen.findByLabelText('Lab'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const picker = await screen.findByRole('group', { name: 'Workspaces' });
    await waitFor(() => expect(picker.getAttribute('aria-invalid')).toBe('true'));
    expect(within(picker).getByText('Choose at least one workspace, or every workspace.')).toBeTruthy();
    expect(workspaces).toBeNull();
  });
});
