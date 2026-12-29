/** Groups as the library's `GET /v1/principals` finds and names them, and how a test picks one in a field for groups. */
import type { Schemas } from '@open-scheduler/core';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { type Handler, json } from './fake-api';

export const GROUPS = [
  { id: 'g-chem', name: 'Chemistry' },
  { id: 'g-phys', name: 'Physics' },
  { id: 'g-old', name: 'Alumni' },
];

/** Answers as the library does: names by key, one it doesn't know with its id and `known: false`; or a search. */
export const groupsAnswer: Handler = (request) => {
  const named = request.query.getAll('principal');
  const found = named.length
    ? named.map((key) => {
        const id = key.slice('group:'.length);
        const group = GROUPS.find((item) => item.id === id);
        return { kind: 'group' as const, id, name: group?.name ?? id, known: group !== undefined };
      })
    : GROUPS.filter((group) => group.name.toLowerCase().includes((request.query.get('query') ?? '').toLowerCase())).map(
        (group) => ({ kind: 'group' as const, ...group, known: true }),
      );
  return json(found satisfies Schemas['NamedPrincipalOut'][]);
};

/** The names of the groups a form or a section has chosen. */
export const chips = (part: HTMLElement) =>
  [...part.querySelectorAll('[data-chip]')].map((chip) => chip.textContent ?? '');

/** Types in the "Groups" field of `part` and takes the group called `name`. */
export async function pickGroup(part: HTMLElement, typed: string, name: string): Promise<void> {
  const search = within(part).getByRole('combobox', { name: 'Groups' });
  act(() => search.focus());
  fireEvent.change(search, { target: { value: typed } });
  fireEvent.click(await screen.findByRole('option', { name }, { timeout: 5000 }));
}

/** Takes the last chip away. */
export function dropLast(part: HTMLElement): void {
  fireEvent.keyDown(within(part).getByRole('combobox', { name: 'Groups' }), { key: 'Backspace' });
}
