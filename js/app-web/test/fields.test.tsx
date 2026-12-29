/**
 * The shared fields (`src/ui/field.tsx`), with a finger and with a mouse: a label, a hint and a refusal tied to the
 * control itself, and what the form sends.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Checkboxes } from '../src/admin/checkboxes';
import { ChoiceLine } from '../src/admin/choices';
import { CONTROL } from '../src/theme/theme';
import { CheckboxField, Field, FieldGroup, SelectField, TextAreaField } from '../src/ui/field';
import { choose, chosen, mouse } from './controls';
import { described, REFUSED, refusal, renderForm } from './part';

const FRUIT = [
  { value: 'a', label: 'Apple' },
  { value: 'b', label: 'Banana' },
];
const GROUPED = [
  { value: 'c', label: 'Carrot', group: 'Vegetables' },
  { value: 'a', label: 'Apple' },
  { value: 'd', label: 'Dill', group: 'Herbs' },
  { value: 'p', label: 'Potato', group: 'Vegetables' },
];

function Follows() {
  const [value, setValue] = useState('a');
  return (
    <>
      <SelectField name="f" label="F" options={FRUIT} value={value} onChange={setValue} />
      <output>{value}</output>
      <button type="button" onClick={() => setValue('a')}>
        back
      </button>
    </>
  );
}

describe('Field', () => {
  it('has its label and its hint, and sends its text', async () => {
    const form = renderForm(<Field name="email" label="Email" hint="At work" defaultValue="a@x.example" />);
    const field = screen.getByRole('textbox', { name: 'Email' });
    expect(described(field)).toBe('At work');
    fireEvent.change(field, { target: { value: 'b@x.example' } });
    form.save();
    await waitFor(() => expect(form.sent).toEqual([{ email: 'b@x.example' }]));
  });

  it('hands what a browser, a password manager and a phone’s keyboard read to the control', () => {
    renderForm(
      <>
        <Field
          name="code"
          label="Code"
          type="text"
          autoComplete="one-time-code"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={6}
          minLength={6}
          spellCheck={false}
          placeholder="123456"
          required
        />
        <Field name="many" label="How many" type="number" min={1} max={5} step={2} disabled />
        <Field name="new" label="Password" type="password" autoComplete="new-password" readOnly />
      </>,
    );
    const attributes = (name: string, of: string[]) => {
      const field = screen.getByLabelText(name);
      expect(field.tagName).toBe('INPUT');
      return Object.fromEntries(of.map((key) => [key, field.getAttribute(key)]));
    };
    expect(
      attributes(
        'Code',
        'name type autocomplete inputmode pattern maxlength minlength spellcheck placeholder'.split(' '),
      ),
    ).toEqual({
      name: 'code',
      type: 'text',
      autocomplete: 'one-time-code',
      inputmode: 'numeric',
      pattern: '[0-9]*',
      maxlength: '6',
      minlength: '6',
      spellcheck: 'false',
      placeholder: '123456',
    });
    expect((screen.getByLabelText('Code') as HTMLInputElement).required).toBe(true);
    expect(attributes('How many', ['type', 'min', 'max', 'step'])).toEqual({
      type: 'number',
      min: '1',
      max: '5',
      step: '2',
    });
    expect((screen.getByLabelText('How many') as HTMLInputElement).disabled).toBe(true);
    expect(attributes('Password', ['type', 'autocomplete'])).toEqual({
      type: 'password',
      autocomplete: 'new-password',
    });
    expect((screen.getByLabelText('Password') as HTMLInputElement).readOnly).toBe(true);
  });

  it('is refused at the control: invalid, focused, described by the refusal and still by its hint', async () => {
    const form = renderForm(
      <>
        <Field name="first" label="First" />
        <Field name="email" label="Email" hint="At work" />
      </>,
      { refuse: () => refusal('email') },
    );
    const field = screen.getByLabelText('Email');
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
    form.save();
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(described(field)).toContain(REFUSED);
    expect(described(field)).toContain('At work');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is brought into view when it has the focus already: the person may have scrolled away to the button', async () => {
    const form = renderForm(<Field name="email" label="Email" />, { refuse: () => refusal('email') });
    const field = screen.getByLabelText('Email');
    field.focus();
    const shown = vi.spyOn(field, 'scrollIntoView');
    form.save();
    await waitFor(() => expect(described(field)).toContain(REFUSED));
    expect(document.activeElement).toBe(field);
    await waitFor(() => expect(shown.mock.calls).toEqual([[{ block: 'nearest' }]]));
  });

  it('keeps its name red while a refusal has put the focus into it', async () => {
    const form = renderForm(<Field name="email" label="Email" />, { refuse: () => refusal('email') });
    const plain = getComputedStyle(screen.getByText('Email')).color;
    form.save();
    const field = screen.getByRole('textbox', { name: 'Email' });
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(getComputedStyle(screen.getByText('Email')).color).not.toBe(plain);
  });

  it('gives its events and its ref as a control of the browser’s does', async () => {
    const seen: string[] = [];
    const ref = { current: null as HTMLInputElement | null };
    renderForm(
      <Field
        name="x"
        label="X"
        ref={ref}
        onChange={(event) => seen.push(`change ${event.target.value} ${event.currentTarget.name}`)}
        onFocus={() => seen.push('focus')}
        onBlur={() => seen.push('blur')}
        onKeyDown={(event) => seen.push(event.key)}
      />,
    );
    expect(ref.current).toBe(screen.getByLabelText('X'));
    await userEvent.type(screen.getByLabelText('X'), 'a');
    fireEvent.blur(screen.getByLabelText('X'));
    expect(seen).toEqual(['focus', 'a', 'change a x', 'blur']);
  });
});

describe('TextAreaField', () => {
  it('has its label, hint and attributes, sends its text, and is refused at the control', async () => {
    let refuse = false;
    const form = renderForm(
      <TextAreaField name="note" label="Note" hint="For all" rows={2} maxLength={9} defaultValue="one" required />,
      { refuse: () => (refuse ? refusal('note') : null) },
    );
    const field = screen.getByLabelText('Note') as HTMLTextAreaElement;
    expect([field.tagName, field.getAttribute('maxlength'), field.required]).toEqual(['TEXTAREA', '9', true]);
    expect(described(field)).toBe('For all');
    fireEvent.change(field, { target: { value: 'two' } });
    form.save();
    await waitFor(() => expect(form.sent).toEqual([{ note: 'two' }]));
    refuse = true;
    form.save();
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(described(field)).toContain(REFUSED);
  });
});

for (const pointer of ['a finger', 'a mouse'] as const) {
  describe(`SelectField with ${pointer}`, () => {
    const start = () => (pointer === 'a mouse' ? mouse() : undefined);

    it('is the right kind of control, with its label and its hint', () => {
      start();
      renderForm(<SelectField name="fruit" label="Fruit" hint="Fresh" options={FRUIT} />);
      const field = screen.getByLabelText('Fruit');
      expect(field.tagName).toBe(pointer === 'a mouse' ? 'DIV' : 'SELECT');
      expect(screen.getByRole('combobox', { name: 'Fruit' })).toBe(field);
      expect(described(field)).toContain('Fresh');
    });

    it('tells its choice as text, and sends it', async () => {
      start();
      const told = vi.fn();
      const form = renderForm(<SelectField name="fruit" label="Fruit" options={FRUIT} onChange={told} />);
      await choose(screen.getByLabelText('Fruit'), 'Banana');
      expect(told.mock.calls).toEqual([['b']]);
      expect(chosen(screen.getByLabelText('Fruit'))).toBe('Banana');
      form.save();
      await waitFor(() => expect(form.sent).toEqual([{ fruit: 'b' }]));
    });

    it('starts at its default, and at its first choice without one or with one it doesn’t hold', async () => {
      start();
      const form = renderForm(
        <>
          <SelectField name="given" label="Given" options={FRUIT} defaultValue="b" />
          <SelectField name="none" label="None" options={FRUIT} />
          <SelectField name="gone" label="Gone" options={FRUIT} defaultValue="z" />
          <SelectField name="held" label="Held" options={FRUIT} value="z" onChange={() => undefined} />
        </>,
      );
      expect(['Given', 'None', 'Gone', 'Held'].map((label) => chosen(screen.getByLabelText(label)))).toEqual([
        'Banana',
        'Apple',
        'Apple',
        'Apple',
      ]);
      form.save();
      await waitFor(() => expect(form.sent).toEqual([{ given: 'b', none: 'a', gone: 'a', held: 'a' }]));
    });

    it('keeps the choice through choices that come later', async () => {
      start();
      const field = (options: typeof FRUIT) => <SelectField name="f" label="F" options={options} defaultValue="b" />;
      const form = renderForm(field([]));
      form.again(field(FRUIT));
      expect(chosen(screen.getByLabelText('F'))).toBe('Banana');
      form.save();
      await waitFor(() => expect(form.sent).toEqual([{ f: 'b' }]));
    });

    it('follows the value it is given', async () => {
      start();
      renderForm(<Follows />);
      await choose(screen.getByLabelText('F'), 'Banana');
      expect(screen.getByRole('status').textContent).toBe('b');
      fireEvent.click(screen.getByRole('button', { name: 'back' }));
      expect(chosen(screen.getByLabelText('F'))).toBe('Apple');
    });

    it('shows its groups after the choices without one, in the order they come first', async () => {
      start();
      const form = renderForm(<SelectField name="food" label="Food" options={GROUPED} defaultValue="p" />);
      const field = screen.getByLabelText('Food');
      if (field instanceof HTMLSelectElement) {
        expect([...field.children].map((child) => child.getAttribute('label') ?? child.textContent)).toEqual([
          'Apple',
          'Vegetables',
          'Herbs',
        ]);
        expect([...field.options].map((option) => option.textContent)).toEqual(['Apple', 'Carrot', 'Potato', 'Dill']);
      } else {
        fireEvent.mouseDown(field);
        const list = await screen.findByRole('listbox');
        expect(list.textContent).toBe('AppleVegetablesCarrotPotatoHerbsDill');
        // The headings aren't choices; each choice says the group it is in.
        const options = within(list).getAllByRole('option');
        expect(options.map((option) => option.textContent)).toEqual(['Apple', 'Carrot', 'Potato', 'Dill']);
        expect(options.map(described)).toEqual(['', 'Vegetables', 'Vegetables', 'Herbs']);
        fireEvent.keyDown(list, { key: 'Escape' });
        await waitFor(() => expect(document.querySelector('[role="listbox"]')).toBeNull());
      }
      await choose(screen.getByLabelText('Food'), 'Dill');
      form.save();
      await waitFor(() => expect(form.sent).toEqual([{ food: 'd' }]));
    });

    it('says it is required, and is refused at the control', async () => {
      start();
      const form = renderForm(<SelectField name="fruit" label="Fruit" hint="Fresh" options={FRUIT} required />, {
        refuse: () => refusal('fruit'),
      });
      const field = screen.getByLabelText('Fruit');
      expect(field instanceof HTMLSelectElement ? field.required : field.getAttribute('aria-required') === 'true').toBe(
        true,
      );
      form.save();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Fruit')));
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(described(field)).toContain(REFUSED);
      expect(described(field)).toContain('Fresh');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('sends nothing while it’s disabled', async () => {
      start();
      const form = renderForm(<SelectField name="fruit" label="Fruit" options={FRUIT} disabled />);
      const field = screen.getByLabelText('Fruit');
      expect(field instanceof HTMLSelectElement ? field.disabled : field.getAttribute('aria-disabled') === 'true').toBe(
        true,
      );
      form.save();
      // (happy-dom sends a disabled <select>'s value, as no browser does.)
      if (pointer === 'a mouse') await waitFor(() => expect(form.sent).toEqual([{}]));
    });

    it('shows a choice without words as an empty one that can be picked', async () => {
      start();
      const form = renderForm(<SelectField name="f" label="F" options={[...FRUIT, { value: '', label: '' }]} />);
      await choose(screen.getByLabelText('F'), '');
      form.save();
      await waitFor(() => expect(form.sent).toEqual([{ f: '' }]));
    });
  });
}

describe('SelectField by keys alone', () => {
  it('opens, moves and picks', async () => {
    mouse();
    const form = renderForm(<SelectField name="fruit" label="Fruit" options={FRUIT} />);
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText('Fruit'));
    await user.keyboard('{Enter}');
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    form.save();
    await waitFor(() => expect(form.sent).toEqual([{ fruit: 'b' }]));
  });
});

describe('a colour', () => {
  const code = () => document.querySelector('.color-code');
  const pick = (value: string) => fireEvent.input(screen.getByLabelText('Color'), { target: { value } });

  it('is a field as high as the others, with its value beside a small swatch, for the eye alone', () => {
    mouse();
    renderForm(<Field name="color" type="color" label="Color" defaultValue="#3355aa" />);
    const input = screen.getByLabelText('Color') as HTMLInputElement;
    const { height, boxSizing, paddingLeft } = getComputedStyle(input);
    expect({ height, boxSizing, paddingLeft }).toEqual({
      height: `${CONTROL}px`,
      boxSizing: 'border-box',
      paddingLeft: '12px',
    });
    expect([input.type, input.name, input.value]).toEqual(['color', 'color', '#3355aa']);
    expect([code()?.textContent, code()?.getAttribute('aria-hidden')]).toEqual(['#3355AA', 'true']);
    pick('#00ff7f');
    expect([code()?.textContent, input.value]).toEqual(['#00FF7F', '#00ff7f']);
  });

  it('shows what the page holds, where the page holds it, and black where nothing is set, as browsers do', () => {
    const heard = vi.fn();
    const { rerender } = renderForm(
      <Field name="color" type="color" label="Color" value="#ffffff" onChange={(event) => heard(event.target.value)} />,
    );
    expect(code()?.textContent).toBe('#FFFFFF');
    pick('#112233');
    expect(heard).toHaveBeenCalledWith('#112233');
    expect(code()?.textContent).toBe('#FFFFFF');
    rerender(<Field name="color" type="color" label="Color" />);
    expect(code()?.textContent).toBe('#000000');
  });
});

/** A page whose stored value is read again: someone else has ticked it. */
function ReadAgain(props: { box(stored: boolean): ReactNode }) {
  const [stored, setStored] = useState(false);
  return (
    <>
      {props.box(stored)}
      <button type="button" onClick={() => setStored(true)}>
        read again
      </button>
    </>
  );
}

describe('ChoiceLine', () => {
  it('wraps a long name without a space rather than widening the page', () => {
    renderForm(<ChoiceLine kind="checkbox" name="agree" label="I agree" />);
    const { overflowWrap, minWidth } = getComputedStyle(screen.getByText('I agree'));
    expect([overflowWrap, minWidth]).toEqual(['anywhere', '0']);
  });
});

describe.each<[name: string, box: (stored: boolean) => ReactNode]>([
  ['CheckboxField', (stored) => <CheckboxField name="agree" label="I agree" defaultChecked={stored} />],
  ['ChoiceLine', (stored) => <ChoiceLine kind="checkbox" name="agree" label="I agree" defaultChecked={stored} />],
  [
    'Checkboxes',
    (stored) => (
      <Checkboxes
        name="agree"
        legend="To"
        options={[{ value: 'on', label: 'I agree' }]}
        defaultValues={stored ? ['on'] : []}
      />
    ),
  ],
])('a box the form holds: %s', (_, box) => {
  const drawn = () => screen.getByRole('checkbox', { name: 'I agree' }) as HTMLInputElement;
  const readAgain = () => fireEvent.click(screen.getByRole('button', { name: 'read again' }));

  it('shows what is stored when that is read again, as a text field does, and sends it', async () => {
    const form = renderForm(<ReadAgain box={box} />);
    expect(drawn().checked).toBe(false);
    readAgain();
    expect(drawn().checked).toBe(true);
    form.save();
    await waitFor(() => expect(form.sent).toEqual([{ agree: 'on' }]));
  });

  it('keeps what a person chose', async () => {
    const form = renderForm(<ReadAgain box={box} />);
    fireEvent.click(drawn());
    fireEvent.click(drawn());
    readAgain();
    expect(drawn().checked).toBe(false);
    form.save();
    await waitFor(() => expect(form.sent).toEqual([{}]));
  });
});

describe('CheckboxField', () => {
  it('can be held by the page', () => {
    const told = vi.fn();
    renderForm(<CheckboxField name="agree" label="I agree" checked onChange={told} />);
    const box = screen.getByRole('checkbox', { name: 'I agree' }) as HTMLInputElement;
    fireEvent.click(box);
    expect(told.mock.calls).toEqual([[false]]);
    expect(box.checked).toBe(true); // the page didn't take it
  });

  it('is named by its label, sends “on”, tells its change, and is refused at the control', async () => {
    let refuse = false;
    const told = vi.fn();
    const form = renderForm(
      <CheckboxField name="agree" label="I agree" hint="To all of it" defaultChecked onChange={told} />,
      { refuse: () => (refuse ? refusal('agree') : null) },
    );
    const box = screen.getByRole('checkbox', { name: 'I agree' }) as HTMLInputElement;
    expect(described(box)).toBe('To all of it');
    form.save();
    await waitFor(() => expect(form.sent).toEqual([{ agree: 'on' }]));
    fireEvent.click(screen.getByText('I agree'));
    expect(told.mock.calls).toEqual([[false]]);
    refuse = true;
    form.save();
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(form.sent[1]).toEqual({});
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(described(box)).toContain(REFUSED);
  });
});

describe('FieldGroup', () => {
  it('is a group with its name and hint, which takes the focus of a refusal of what it holds', async () => {
    const form = renderForm(
      <FieldGroup name="roles" legend="Roles" hint="Who may">
        <input name="other" aria-label="Other" />
      </FieldGroup>,
      { refuse: () => refusal('roles.0.id') },
    );
    const group = screen.getByRole('group', { name: 'Roles' });
    expect(described(group)).toBe('Who may');
    form.save();
    await waitFor(() => expect(document.activeElement).toBe(group));
    expect(group.getAttribute('aria-invalid')).toBe('true');
    expect(described(group)).toContain(REFUSED);
  });
});

describe('Form', () => {
  it('tells what no field shows in a summary that takes the focus, a hidden value’s included', async () => {
    const form = renderForm(<input type="hidden" name="kept" value="1" />, { refuse: () => refusal('kept') });
    form.save();
    const summary = await screen.findByRole('alert');
    expect(summary.textContent).toContain(REFUSED);
    // A moment after it is drawn.
    await waitFor(() => expect(document.activeElement).toBe(summary));
  });

  it('waits while it’s sent: its button is off, says so, and keeps its name', async () => {
    let answer = () => {};
    const waits = new Promise<void>((done) => {
      answer = done;
    });
    const { Form } = await import('../src/ui/form');
    const { renderPart } = await import('./part');
    renderPart(
      <Form submit="Save" onSubmit={() => waits} actions={<button type="button">Cancel</button>}>
        <Field name="x" label="X" />
      </Form>,
    );
    const button = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(button.disabled).toBe(true));
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: 'Save' })).toBe(button);
    answer();
    await waitFor(() => expect(button.disabled).toBe(false));
  });
});
