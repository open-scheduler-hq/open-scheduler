/** `SearchField`: a long list found by typing, with keys alone; its value is what the form sends. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SearchField } from '../src/ui/search-field';
import { mouse } from './controls';
import { described, REFUSED, refusal, renderForm } from './part';

const PEOPLE = Array.from({ length: 500 }, (_, index) => ({
  value: `p-${index}`,
  label: `Person ${index}`,
  detail: `person.${index}@${index === 321 ? 'odd' : 'x'}.example`,
}));

for (const pointer of ['a finger', 'a mouse'] as const) {
  describe(`SearchField with ${pointer}`, () => {
    const start = () => (pointer === 'a mouse' ? mouse() : undefined);

    it('finds one of 500 by typing and takes it with Arrow and Enter, without sending the form', async () => {
      start();
      const told = vi.fn();
      const form = renderForm(
        <SearchField name="person" label="Person" hint="Who it’s for" options={PEOPLE} onChange={told} />,
      );
      const field = screen.getByRole('combobox', { name: 'Person' });
      expect(described(field)).toContain('Who it’s for');
      const user = userEvent.setup();
      await user.tab();
      expect(document.activeElement).toBe(field);
      await user.keyboard('49');
      const list = await screen.findByRole('listbox');
      // Person 49, 149, 249, 349, 449, 490 … 499.
      expect(within(list).getAllByRole('option')).toHaveLength(15);
      await user.keyboard('{ArrowDown}{Enter}');
      await waitFor(() => expect((field as HTMLInputElement).value).toBe('Person 149'));
      expect(form.sent).toEqual([]);
      expect(told.mock.calls).toEqual([['p-149']]);
      form.save();
      await waitFor(() => expect(form.sent).toEqual([{ person: 'p-149' }]));
    });

    it('finds by the detail too, and shows it', async () => {
      start();
      const form = renderForm(<SearchField name="person" label="Person" options={PEOPLE} />);
      const user = userEvent.setup();
      await user.tab();
      await user.keyboard('dd.ex');
      const option = await screen.findByRole('option');
      expect(option.textContent).toContain('Person 321');
      expect(option.textContent).toContain('person.321@odd.example');
      await user.click(option);
      form.save();
      await waitFor(() => expect(form.sent).toEqual([{ person: 'p-321' }]));
    });

    it('starts at its value, sends nothing chosen as empty, and gives the chosen one back when text is left', async () => {
      start();
      const form = renderForm(
        <>
          <SearchField name="one" label="One" options={PEOPLE} defaultValue="p-7" required />
          <SearchField name="none" label="None" options={PEOPLE} />
          <SearchField name="gone" label="Gone" options={PEOPLE} defaultValue="p-9999" />
        </>,
      );
      const field = screen.getByLabelText('One') as HTMLInputElement;
      expect(field.value).toBe('Person 7');
      expect(field.required).toBe(true);
      const user = userEvent.setup();
      await user.tab();
      await user.keyboard('zzz');
      fireEvent.blur(field);
      await waitFor(() => expect(field.value).toBe('Person 7'));
      form.save();
      await waitFor(() => expect(form.sent).toEqual([{ one: 'p-7', none: '', gone: '' }]));
    });

    it('is refused at the control', async () => {
      start();
      const form = renderForm(<SearchField name="person" label="Person" options={PEOPLE} hint="Who" />, {
        refuse: () => refusal('person'),
      });
      const field = screen.getByLabelText('Person');
      form.save();
      await waitFor(() => expect(document.activeElement).toBe(field));
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(described(field)).toContain(REFUSED);
      expect(described(field)).toContain('Who');
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });
}

describe('SearchField in German', () => {
  it('says that nothing fits', async () => {
    mouse();
    renderForm(<SearchField name="person" label="Person" options={PEOPLE} />, { tag: 'de' });
    const user = userEvent.setup();
    await user.tab();
    await user.keyboard('zzz');
    expect(await screen.findByText('Keine Optionen')).toBeTruthy();
  });
});
