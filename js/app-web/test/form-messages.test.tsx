/**
 * `Form`: what refused a field stands at it until that field holds something else, whatever kind of field it is; the
 * other fields keep theirs, and the next refusal says its own.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { formProblem } from '../src/admin/refusal';
import { ApiProblem } from '../src/api/problems';
import { DayField } from '../src/ui/day-field';
import { CheckboxField, Field, SelectField } from '../src/ui/field';
import { Form } from '../src/ui/form';
import { choose, setDay } from './controls';
import { renderPart } from './part';

const FIELDS = ['name', 'first', 'kind', 'agreed'];
const OPTIONS = [
  { value: 'a', label: 'Apple' },
  { value: 'b', label: 'Banana' },
];

/** Every field refused, each time it's sent. */
function Refused() {
  const [first, setFirst] = useState('');
  return (
    <Form
      submit="Save"
      onSubmit={async () => {
        throw formProblem(FIELDS.map((name) => ({ path: [name], code: 'value.required' })));
      }}
    >
      <Field name="name" label="Name" />
      <DayField name="first" label="First day" value={first} onChange={setFirst} />
      <SelectField name="kind" label="Kind" options={OPTIONS} defaultValue="a" />
      <CheckboxField name="agreed" label="Agreed" />
    </Form>
  );
}

const messages = () => screen.queryAllByText('This field is required.').length;

describe('a field’s message', () => {
  it.each<[string, () => unknown]>([
    ['a text', () => fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada' } })],
    ['a day', () => setDay(screen.getByLabelText('First day'), '2027-03-01')],
    ['a list', () => choose(screen.getByLabelText('Kind'), 'Banana')],
    ['a tick', () => fireEvent.click(screen.getByLabelText('Agreed'))],
  ])('goes when it changes (%s), and the others’ stay', async (_, change) => {
    renderPart(<Refused />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(messages()).toBe(FIELDS.length));
    await change();
    await waitFor(() => expect(messages()).toBe(FIELDS.length - 1));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(messages()).toBe(FIELDS.length));
  });

  it('stays while nothing in it changes', async () => {
    renderPart(<Refused />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(messages()).toBe(FIELDS.length));
    fireEvent.click(screen.getByLabelText('Name'));
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Tab' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(messages()).toBe(FIELDS.length);
  });
});

/** Refused for `items`, of which the form shows only "Name". */
const Hidden = (props: { items: { path: (string | number)[]; code: string; params?: Record<string, unknown> }[] }) => (
  <Form
    submit="Save"
    onSubmit={async () => {
      const errors = props.items.map((item) => ({ params: {}, ...item }));
      throw new ApiProblem({ status: 422, title: '', code: 'validation_failed', detail: '', params: {}, errors });
    }}
  >
    <Field name="name" label="Name" />
  </Form>
);

describe('what is missing and the form doesn’t show', () => {
  const invalid = (reason: string, params = {}) => ({ code: 'value.invalid', params: { reason, ...params } });

  it.each([
    ['no value', { code: 'value.required' }],
    ['no such key', invalid('missing')],
    ['an empty text', invalid('string_too_short', { min_length: 1 })],
    ['an empty list', invalid('too_short', { min_length: 1 })],
  ])('is named (%s)', async (_, item) => {
    renderPart(<Hidden items={[{ path: ['body', 'fields', 'serial_number'], ...item }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'A value this page doesn’t show is missing: “serial_number”. Reload the page and try again.',
    );
  });

  it('is named by the list it is in, not by its place there', async () => {
    renderPart(<Hidden items={[{ path: ['body', 'roles', 0], code: 'value.required' }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('“roles”');
  });

  it('leaves the other texts, and those at a field, as they are', async () => {
    const items = [
      { path: ['name'], ...invalid('missing') },
      { path: ['code'], ...invalid('string_too_short', { min_length: 3 }) },
    ];
    renderPart(<Hidden items={items} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Enter at least 3 characters.');
    expect(screen.getByText('Fill this in.')).toBeTruthy();
  });
});
