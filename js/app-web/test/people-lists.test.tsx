/**
 * The teams' lists (M10 spec §4.1): people managers add, rename and remove the options of Team, Job role and Skills;
 * one save reads the Person type again and changes only those options, keeping what someone else added meanwhile.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ResourceTypeOut } from '../src/api/types';
import { json } from './fake-api';
import { peopleWorld, personType } from './people';
import { renderApp } from './render';

type Defs = { key: string; options: { value: string; label: string }[] | null }[];

describe('the teams’ lists', () => {
  it('adds, renames and removes options in one save, keeping one added meanwhile', async () => {
    let reads = 0;
    const meanwhile = personType();
    meanwhile.field_defs.find((def) => def.key === 'skills')?.options?.push({ value: 'rust', label: 'Rust' });
    const api = peopleWorld({
      can: ['products.people_write'],
      more: {
        'GET /api/v1/resource-types': () => {
          reads += 1;
          return json({ items: [reads === 1 ? personType() : meanwhile], next_cursor: null });
        },
        'PATCH /api/v1/resource-types/{resource_type_id}': (request) =>
          json({ ...meanwhile, ...(request.body as Partial<ResourceTypeOut>) }),
      },
    });
    renderApp('/o/a/people/lists', api);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Team 1' }), { target: { value: 'Design & UX' } });
    const remove = screen.getByRole('button', { name: 'Remove Sales from Team' });
    fireEvent.mouseOver(remove); // a cross: what it does is said to who points at it
    expect((await screen.findByRole('tooltip')).textContent).toBe('Remove Sales from Team');
    fireEvent.click(remove);
    fireEvent.change(screen.getByRole('textbox', { name: 'New in Job role' }), { target: { value: 'Tester' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Job role' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the lists' }));
    await waitFor(() => expect(api.requests.some((request) => request.method === 'PATCH')).toBe(true));
    const patched = api.requests.find((request) => request.method === 'PATCH')?.body as
      | { field_defs: Defs }
      | undefined;
    const defs = patched?.field_defs ?? [];
    const options = (key: string) => defs.find((def) => def.key === key)?.options;
    expect(options('team')).toEqual([{ value: 'design', label: 'Design & UX' }]);
    expect(options('job_role')).toEqual([
      { value: 'engineer', label: 'Engineer' },
      { value: 'manager', label: 'Manager' },
      { value: 'Tester', label: 'Tester' },
    ]);
    expect(options('skills')).toContainEqual({ value: 'rust', label: 'Rust' });
    expect(defs.find((def) => def.key === 'email')).toEqual(meanwhile.field_defs.find((def) => def.key === 'email'));
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('refuses an empty or repeated name before saving', async () => {
    const api = peopleWorld({ can: ['products.people_write'] });
    renderApp('/o/a/people/lists', api);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Team 2' }), { target: { value: 'design' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save the lists' }));
    expect(await screen.findByText('Team has “design” twice.')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Team 2' }), { target: { value: ' ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save the lists' }));
    expect(await screen.findByText('Every option of Team needs a name.')).toBeTruthy();
    expect(api.requests.some((request) => request.method === 'PATCH')).toBe(false);
  });

  it('is for people managers only', async () => {
    renderApp('/o/a/people/lists', peopleWorld({ can: ['products.people_plan'] }));
    expect(await screen.findByText('Only people managers change the lists.')).toBeTruthy();
  });
});
