/**
 * The day and time fields (`src/ui/day-field.tsx`): ISO text in and out, whatever the browser's zone; the system's own
 * inputs with a finger, MUI's pickers with a mouse, whose order and words are the person's. A half-typed or impossible
 * day stops the form at its field. More about typing is in the browser (js/e2e/tests-app/controls.spec.ts).
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { startTransition, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DayField, DayTimeField, TimeField } from '../src/ui/day-field';
import { dayFormat, fieldLocale, timeFormat } from '../src/ui/day-format';
import { dayOf, mouse, setDay, setTime } from './controls';
import { described, REFUSED, refusal, renderForm } from './part';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function Follows() {
  const [value, setValue] = useState('');
  return (
    <>
      <DayField name="day" label="First day" value={value} onChange={setValue} />
      <output>{value}</output>
    </>
  );
}

/** A page with a day of its own for none (Find & book, whose address may name no day). */
function FallsBack(props: { told(value: string): void }) {
  const [value, setValue] = useState('2027-03-04');
  return (
    <DayField
      name="day"
      label="First day"
      value={value || '2027-01-31'}
      onChange={(next) => {
        props.told(next);
        setValue(next);
      }}
    />
  );
}

/** A page that shows what it was told only when the test says so, as one that keeps it in its address. */
function Slow(props: { page: { answer(): void } }) {
  const [value, setValue] = useState('2027-03-04');
  const heard = useRef(value);
  props.page.answer = () => setValue(heard.current);
  return (
    <DayField
      name="day"
      label="First day"
      value={value}
      onChange={(next) => {
        heard.current = next;
      }}
    />
  );
}

/** Takes so long to draw that React lets something else come in between after it. */
function Heavy(props: { drawn(): void }) {
  props.drawn();
  const until = performance.now() + 15;
  while (performance.now() < until);
  return null;
}

/** A page whose day comes as the router's address does, in a transition that something else may interrupt. */
function Moves(props: { page: { move(): void; press(): void; past(): void } }) {
  const [value, setValue] = useState('2027-03-04');
  const [presses, setPresses] = useState(0);
  props.page.move = () => startTransition(() => setValue('2027-03-20'));
  props.page.press = () => flushSync(() => setPresses((now) => now + 1));
  return (
    <>
      <DayField name="day" label="First day" value={value} />
      {['a', 'b', 'c', 'd'].map((key) => (
        <Heavy key={key} drawn={() => value === '2027-03-20' && props.page.past()} />
      ))}
      <output>{`${value} ${presses}`}</output>
    </>
  );
}

/** A page that answers a day it's told with another one, `answers[day]`, and makes nothing of a day not among them. */
function Answers(props: { answers: Record<string, string>; told(value: string): void }) {
  const [value, setValue] = useState('2027-03-04');
  return (
    <DayField
      name="day"
      label="First day"
      value={value}
      onChange={(next) => {
        props.told(next);
        setValue((now) => props.answers[next] ?? now);
      }}
    />
  );
}

interface Redraws {
  again(): void;
  /** Once it is drawn, and its effects are still to run. */
  drawn(): void;
}

/** That page, drawn again when the test says so, as when an answer of the server's comes in. */
function Redrawn(props: { page: Redraws; told(value: string): void }) {
  const { page, told } = props;
  const [round, setRound] = useState(0);
  page.again = () => setRound(round + 1);
  useLayoutEffect(() => {
    if (round > 0) queueMicrotask(page.drawn);
  }, [page, round]);
  return <FallsBack told={told} />;
}

/** What a browser tells a section of, no more than MUI listens to for it. */
function digit(section: HTMLElement) {
  section.textContent = '2';
  section.dispatchEvent(new InputEvent('input', { data: '2', inputType: 'insertText', bubbles: true }));
}
function remove(section: HTMLElement) {
  section.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
}
function paste(section: HTMLElement) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  section.dispatchEvent(Object.assign(event, { clipboardData: { getData: () => '2' } }));
}

/** Types into a picker's sections as they come, as a person does: each goes on to the next when it's full. */
async function typed(field: HTMLElement, keys: string): Promise<void> {
  const user = userEvent.setup();
  await user.click(within(field).getAllByRole('spinbutton')[0] as HTMLElement);
  await user.keyboard(keys);
}

const shown = (field: HTMLElement) =>
  within(field)
    .getAllByRole('spinbutton')
    .map((section) => section.textContent);

describe('dayFormat', () => {
  it('is the order each place writes a day in', () => {
    expect(dayFormat('en-US')).toBe('MM/DD/YYYY');
    expect(dayFormat('en-GB')).toBe('DD/MM/YYYY');
    expect(dayFormat('en')).toBe('MM/DD/YYYY');
    expect(dayFormat('de')).toBe('DD.MM.YYYY');
    expect(dayFormat('de-AT')).toBe('DD.MM.YYYY');
    expect(dayFormat('en-CA')).toBe('YYYY-MM-DD');
    expect(dayFormat('en-ZA')).toBe('YYYY/MM/DD');
  });
});

describe('timeFormat', () => {
  it('has 24 hours, or twelve with AM and PM, as each place does', () => {
    expect([timeFormat('de'), timeFormat('en-GB'), timeFormat('en-US')]).toEqual(['HH:mm', 'HH:mm', 'hh:mm A']);
  });
});

describe('fieldLocale', () => {
  it('is the person’s own when it names a place, else the browser’s in the app’s language, else that language', () => {
    expect(fieldLocale('en-GB', ['de-DE'])).toBe('en-GB');
    expect(fieldLocale('en', ['de-DE', 'en-GB', 'en-US'])).toBe('en-GB');
    expect(fieldLocale('de', ['en-US'])).toBe('de');
    expect(fieldLocale('de', ['de-CH'])).toBe('de-CH');
    // A French person reads our English words, and their own dates everywhere: the fields take their order too.
    expect(fieldLocale('fr', ['fr-FR'])).toBe('fr');
    expect(dayFormat('fr')).toBe('DD/MM/YYYY');
  });
});

for (const pointer of ['a finger', 'a mouse'] as const) {
  describe(`the day and time fields with ${pointer}`, () => {
    const start = () => (pointer === 'a mouse' ? mouse() : undefined);

    it('are the right kind of control, with a label and a hint', () => {
      start();
      renderForm(
        <>
          <DayField name="day" label="First day" hint="Of the leave" />
          <TimeField name="time" label="From" hint="Opens" />
          <DayTimeField name="at" label="Starts" hint="In Berlin" />
        </>,
      );
      for (const [label, hint, type] of [
        ['First day', 'Of the leave', 'date'],
        ['From', 'Opens', 'time'],
        ['Starts', 'In Berlin', 'datetime-local'],
      ] as const) {
        const field = screen.getByLabelText(label);
        if (pointer === 'a mouse') expect(screen.getByRole('group', { name: label })).toBe(field);
        else expect(field.getAttribute('type')).toBe(type);
        expect(described(field)).toContain(hint);
      }
    });

    it('send the ISO text they start with, and nothing while empty', async () => {
      start();
      const form = renderForm(
        <>
          <DayField name="day" label="First day" defaultValue="2027-03-04" />
          <TimeField name="time" label="Time" defaultValue="09:30" />
          <DayTimeField name="at" label="At" defaultValue="2027-03-04T09:30" />
          <DayField name="none" label="Nothing" />
          <DayField name="off" label="Off" defaultValue="2027-03-04" disabled />
        </>,
      );
      form.save();
      await waitFor(() =>
        expect(form.sent).toEqual([{ day: '2027-03-04', time: '09:30', at: '2027-03-04T09:30', none: '' }]),
      );
    });

    it('send what is entered, and tell it as ISO text', async () => {
      start();
      const day = vi.fn();
      const time = vi.fn();
      const form = renderForm(
        <>
          <DayField name="day" label="First day" onChange={day} />
          <TimeField name="time" label="Time" onChange={time} />
        </>,
        { tag: 'de-DE' },
      );
      await setDay(screen.getByLabelText('First day'), '2027-04-03');
      await setTime(screen.getByLabelText('Time'), '09:05');
      expect(day).toHaveBeenLastCalledWith('2027-04-03');
      expect(time).toHaveBeenLastCalledWith('09:05');
      expect(dayOf(screen.getByLabelText('First day'))).toBe('2027-04-03');
      form.save();
      await waitFor(() => expect(form.sent).toEqual([{ day: '2027-04-03', time: '09:05' }]));
    });

    it('never move a time the browser’s zone skips', async () => {
      start();
      vi.stubEnv('TZ', 'Europe/Berlin');
      expect(new Date(2027, 2, 28, 2, 30).getHours()).toBe(3);
      const form = renderForm(<DayTimeField name="at" label="At" defaultValue="2027-03-28T02:30" />);
      expect(dayOf(screen.getByLabelText('At'))).toBe('2027-03-28T02:30');
      form.save();
      await waitFor(() => expect(form.sent).toEqual([{ at: '2027-03-28T02:30' }]));
    });

    it('follow the value they are given', () => {
      start();
      const form = renderForm(<DayField name="day" label="First day" value="2027-03-04" onChange={() => undefined} />);
      expect(dayOf(screen.getByLabelText('First day'))).toBe('2027-03-04');
      form.again(<DayField name="day" label="First day" value="2028-01-31" onChange={() => undefined} />);
      expect(dayOf(screen.getByLabelText('First day'))).toBe('2028-01-31');
      form.again(<DayField name="day" label="First day" value="" onChange={() => undefined} />);
      expect(dayOf(screen.getByLabelText('First day'))).toBe('');
    });

    it('are refused at the control, with the hint still there', async () => {
      start();
      const form = renderForm(<DayField name="day" label="First day" hint="The first" />, {
        refuse: () => refusal('day'),
      });
      const field = screen.getByLabelText('First day');
      form.save();
      await waitFor(() => expect(field.contains(document.activeElement)).toBe(true));
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(described(field)).toContain(REFUSED);
      expect(described(field)).toContain('The first');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('say they are required', () => {
      start();
      renderForm(<DayField name="day" label="First day" required />);
      const field = screen.getByLabelText('First day');
      if (field instanceof HTMLInputElement) expect(field.required).toBe(true);
      else expect(described(field)).toContain('Required');
    });
  });
}

describe('typing with a mouse’s browser', () => {
  it('reads 03/04/2027 as April 3 in the UK, as March 4 in the US', async () => {
    mouse();
    const form = renderForm(<DayField name="day" label="First day" />, { tag: 'en-GB' });
    expect(shown(screen.getByLabelText('First day'))).toEqual(['DD', 'MM', 'YYYY']);
    await typed(screen.getByLabelText('First day'), '03042027');
    form.save();
    await waitFor(() => expect(form.sent).toEqual([{ day: '2027-04-03' }]));
    form.unmount();
    const other = renderForm(<DayField name="day" label="First day" />, { tag: 'en-US' });
    expect(shown(screen.getByLabelText('First day'))).toEqual(['MM', 'DD', 'YYYY']);
    await typed(screen.getByLabelText('First day'), '03042027');
    other.save();
    await waitFor(() => expect(other.sent).toEqual([{ day: '2027-03-04' }]));
  });

  it('has German words and German’s order', () => {
    mouse();
    renderForm(
      <>
        <DayField name="day" label="Erster Tag" />
        <TimeField name="time" label="Zeit" />
      </>,
      { tag: 'de' },
    );
    expect(shown(screen.getByLabelText('Erster Tag'))).toEqual(['TT', 'MM', 'JJJJ']);
    expect(shown(screen.getByLabelText('Zeit'))).toEqual(['hh', 'mm']);
    expect(screen.getAllByRole('button', { name: /auswählen/ })).toHaveLength(2);
  });

  it('refuses 31.02. at the field, names the format, and sends nothing', async () => {
    mouse();
    const told = vi.fn();
    const form = renderForm(<DayField name="day" label="Erster Tag" defaultValue="" onChange={told} />, { tag: 'de' });
    const field = screen.getByLabelText('Erster Tag');
    await typed(field, '31022027');
    expect(shown(field)).toEqual(['31', '02', '2027']);
    form.save();
    await waitFor(() => expect(field.contains(document.activeElement)).toBe(true));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(described(field)).toContain('TT.MM.JJJJ');
    expect(form.sent).toEqual([]);
    // It never told the page a day that isn't one.
    expect(told.mock.calls.flat().filter((value) => value !== '')).toEqual([]);
  });

  it('refuses a half-typed day and a half-typed time', async () => {
    mouse();
    const form = renderForm(
      <>
        <DayField name="day" label="First day" />
        <TimeField name="time" label="Time" />
      </>,
      { tag: 'en-GB' },
    );
    await typed(screen.getByLabelText('First day'), '0304');
    await typed(screen.getByLabelText('Time'), '09');
    form.save();
    await waitFor(() => expect(screen.getByLabelText('First day').getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByLabelText('Time').getAttribute('aria-invalid')).toBe('true');
    // The focus is in the first of the two.
    expect(screen.getByLabelText('First day').contains(document.activeElement)).toBe(true);
    expect(described(screen.getByLabelText('First day'))).toContain('DD/MM/YYYY');
    expect(described(screen.getByLabelText('Time'))).toContain('hh:mm');
    expect(form.sent).toEqual([]);
  });

  it('tells the page at once when half a day, or none, is cleared, so nothing sends the day it held', async () => {
    mouse();
    const told = vi.fn();
    renderForm(<DayField name="day" label="First day" defaultValue="2027-03-04" onChange={told} />, { tag: 'en-GB' });
    const field = screen.getByLabelText('First day');
    const user = userEvent.setup();
    const clear = () => fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await user.click(within(field).getAllByRole('spinbutton')[0] as HTMLElement);
    await user.keyboard('{Backspace}');
    expect(told).not.toHaveBeenCalled();
    clear();
    expect(told.mock.calls).toEqual([['']]);
    // 4 March, then 31.02. over it.
    await typed(field, '04032027');
    await typed(field, '3102');
    expect(shown(field)).toEqual(['31', '02', '2027']);
    expect(told).toHaveBeenLastCalledWith('2027-03-31');
    told.mockClear();
    clear();
    expect(told.mock.calls).toEqual([['']]);
    expect(shown(field).join('')).not.toMatch(/[0-9]/);
  });

  it('tells it once, however fast the keys come', async () => {
    mouse();
    const told = vi.fn();
    renderForm(<DayField name="day" label="First day" defaultValue="2027-03-04" onChange={told} />, { tag: 'en-GB' });
    const field = screen.getByLabelText('First day');
    const user = userEvent.setup();
    const [day, month, year] = within(field).getAllByRole('spinbutton') as HTMLElement[];
    for (const section of [day, month]) {
      await user.click(section as HTMLElement);
      await user.keyboard('{Backspace}');
    }
    await user.click(year as HTMLElement);
    // The key that empties it goes down; what comes before the page is drawn again tells nothing more.
    await user.keyboard('{Backspace>}');
    act(() => {
      for (let key = 0; key < 3; key++) fireEvent.keyUp(field, { key: 'Backspace' });
    });
    expect(told.mock.calls).toEqual([['']]);
  });

  it('shows the page’s day again once left empty, when the page has one of its own for none', async () => {
    mouse();
    const form = renderForm(<DayField name="day" label="First day" value="2027-03-04" onChange={() => undefined} />, {
      tag: 'en-GB',
    });
    const field = screen.getByLabelText('First day');
    const user = userEvent.setup();
    await user.click(within(field).getAllByRole('spinbutton')[0] as HTMLElement);
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(dayOf(field)).toBe('');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(dayOf(field)).toBe('2027-03-04'));
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
    // Not before it was seen.
    expect(form.sent).toEqual([]);
    form.save();
    await waitFor(() => expect(form.sent).toEqual([{ day: '2027-03-04' }]));
  });

  it('stays at the part being typed when Enter refuses half a day, which can be typed on', async () => {
    mouse();
    const form = renderForm(<DayField name="day" label="First day" />, { tag: 'en-GB' });
    const field = screen.getByLabelText('First day');
    await typed(field, '03');
    const month = document.activeElement;
    expect(month).toBe(within(field).getAllByRole('spinbutton')[1]);
    fireEvent.submit(field.closest('form') as HTMLFormElement);
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement).toBe(month);
    await userEvent.setup().keyboard('042027');
    expect(dayOf(field)).toBe('2027-04-03');
    expect(form.sent).toEqual([]);
  });

  it('shows a year of two digits as it is, not as one of our time', () => {
    mouse();
    renderForm(<DayField name="day" label="First day" defaultValue="0050-01-02" />, { tag: 'en-GB' });
    expect(shown(screen.getByLabelText('First day'))).toEqual(['02', '01', '0050']);
  });

  it('waits for the end of a press that leaves the field: its text would move what is being pressed', async () => {
    mouse();
    const form = renderForm(<DayField name="day" label="First day" />, { tag: 'en-GB' });
    const field = screen.getByLabelText('First day');
    const user = userEvent.setup();
    await user.click(within(field).getAllByRole('spinbutton')[0] as HTMLElement);
    await user.keyboard('04');
    const save = screen.getByRole('button', { name: 'Save' });
    await user.pointer({ keys: '[MouseLeft>]', target: save });
    expect(field.contains(document.activeElement)).toBe(false);
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
    await user.pointer({ keys: '[/MouseLeft]', target: save });
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    await waitFor(() => expect(field.contains(document.activeElement)).toBe(true));
    expect(form.sent).toEqual([]);
  });

  it('says so when the person leaves the field, and stops once the day is one', async () => {
    mouse();
    renderForm(<DayField name="day" label="First day" />, { tag: 'en-GB' });
    const field = screen.getByLabelText('First day');
    await typed(field, '0304');
    // While it's being typed it isn't wrong yet.
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
    fireEvent.blur(document.activeElement as HTMLElement);
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    const user = userEvent.setup();
    await user.click(within(field).getAllByRole('spinbutton')[2] as HTMLElement);
    await user.keyboard('2027');
    await waitFor(() => expect(field.getAttribute('aria-invalid')).not.toBe('true'));
  });

  it('stays the person’s while a page that follows it draws again', async () => {
    mouse();
    renderForm(<Follows />, { tag: 'en-GB' });
    await typed(screen.getByLabelText('First day'), '03042027');
    expect(screen.getByRole('status').textContent).toBe('2027-04-03');
  });

  it('keeps what is being typed when the page catches up with the day before it', async () => {
    const page = { answer: () => {} };
    renderForm(<Slow page={page} />);
    const field = screen.getByLabelText<HTMLInputElement>('First day');
    fireEvent.change(field, { target: { value: '2027-03-15' } });
    // The year is typed anew.
    fireEvent.change(field, { target: { value: '0002-03-15' } });
    act(() => page.answer());
    expect(field.value).toBe('0002-03-15');
    fireEvent.change(field, { target: { value: '2028-03-15' } });
    act(() => page.answer());
    expect(field.value).toBe('2028-03-15');
  });

  it('shows the day the page puts in also when its drawing is begun anew', async () => {
    const page = { move: () => {}, press: () => {}, past: () => {} };
    renderForm(<Moves page={page} />);
    const field = screen.getByLabelText<HTMLInputElement>('First day');
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
    try {
      // The drawing has come past the field, and isn't at its end.
      await new Promise<void>((resolve) => {
        page.past = resolve;
        page.move();
      });
      expect(screen.getByRole('status').textContent).toBe('2027-03-04 0');
      page.press();
      await vi.waitFor(() => expect(screen.getByRole('status').textContent).toBe('2027-03-20 1'));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(field.value).toBe('2027-03-20');
  });

  it('tells the page a day again after the page put another in for it', () => {
    const told = vi.fn();
    const answers = { '2027-03-16': '2027-03-20', '2027-03-17': '2027-03-15' };
    renderForm(<Answers answers={answers} told={told} />);
    const field = screen.getByLabelText<HTMLInputElement>('First day');
    // The page makes nothing of the 15th, and then puts it in for the 17th.
    for (const day of ['2027-03-16', '2027-03-16', '2027-03-15', '2027-03-17', '2027-03-17']) {
      told.mockClear();
      fireEvent.change(field, { target: { value: day } });
      expect(told.mock.calls, day).toEqual([[day]]);
    }
  });

  it('tells the page nothing of a day on its way, so a page with a day of its own for none doesn’t put that in', async () => {
    mouse();
    const told = vi.fn();
    renderForm(<FallsBack told={told} />, { tag: 'en-GB' });
    const field = screen.getByLabelText('First day');
    const year = within(field).getAllByRole('spinbutton')[2] as HTMLElement;
    const user = userEvent.setup();
    await user.click(year);
    // One key at a time, the page drawn after each: as a person types, not all at once.
    for (const key of '2028') {
      await user.keyboard(key);
      expect(shown(field).slice(0, 2)).toEqual(['04', '03']);
    }
    expect(dayOf(field)).toBe('2028-03-04');
    expect(told.mock.calls).toEqual([['2028-03-04']]);
  });

  // Each by itself: MUI takes a digit on `input`, Delete on `keydown`, and a paste has neither.
  it.each([
    { what: 'a digit', act: digit, left: ['04', '03', '0002'] },
    { what: 'Delete', act: remove, left: ['04', '03', 'YYYY'] },
    { what: 'a paste', act: paste, left: ['04', '03', '2'] },
  ])('keeps the rest of the day when the page was drawn again just before $what', async ({ act: press, left }) => {
    mouse();
    const told = vi.fn();
    const page: Redraws = { again: () => undefined, drawn: () => undefined };
    renderForm(<Redrawn page={page} told={told} />, { tag: 'en-GB' });
    const field = screen.getByLabelText('First day');
    const year = within(field).getAllByRole('spinbutton')[2] as HTMLElement;
    await userEvent.setup().click(year);
    const react = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    react.IS_REACT_ACT_ENVIRONMENT = false; // `act` would run the effects at once
    try {
      await new Promise<void>((resolve) => {
        page.drawn = () => {
          press(year);
          setTimeout(resolve, 50);
        };
        page.again();
      });
    } finally {
      react.IS_REACT_ACT_ENVIRONMENT = true;
    }
    expect(shown(field)).toEqual(left);
    expect(told).not.toHaveBeenCalled();
  });

  it('tells the page once the field is emptied, also after a day on its way', async () => {
    mouse();
    const told = vi.fn();
    renderForm(<DayField name="day" label="First day" defaultValue="2027-03-04" onChange={told} />, { tag: 'en-GB' });
    const field = screen.getByLabelText('First day');
    const user = userEvent.setup();
    for (const section of within(field).getAllByRole('spinbutton')) {
      expect(told).not.toHaveBeenCalled();
      await user.click(section);
      await user.keyboard('{Backspace}');
    }
    expect(dayOf(field)).toBe('');
    expect(told.mock.calls).toEqual([['']]);
  });
});

describe('the system’s inputs', () => {
  it('refuse a half-typed day as the pickers do', async () => {
    const form = renderForm(<DayField name="day" label="First day" />, { tag: 'en-GB' });
    const field = screen.getByLabelText('First day') as HTMLInputElement;
    // A browser's own field says '' for half a day, and this.
    Object.defineProperty(field, 'validity', { value: { badInput: true }, configurable: true });
    form.save();
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(described(field)).toContain('DD/MM/YYYY');
    expect(form.sent).toEqual([]);
  });

  it('tell the page nothing of a year on its way, nor of half a day, and that they’re emptied', () => {
    const told = vi.fn();
    renderForm(<FallsBack told={told} />, { tag: 'en-GB' });
    const field = screen.getByLabelText('First day') as HTMLInputElement;
    for (const value of ['0002-03-04', '0020-03-04', '0202-03-04', '2028-03-04']) {
      fireEvent.change(field, { target: { value } });
      expect(field.value).toBe(value);
    }
    expect(told.mock.calls).toEqual([['2028-03-04']]);
    Object.defineProperty(field, 'validity', { value: { badInput: true }, configurable: true });
    fireEvent.change(field, { target: { value: '' } });
    expect(told).toHaveBeenCalledTimes(1);
    Object.defineProperty(field, 'validity', { value: { badInput: false }, configurable: true });
    fireEvent.change(field, { target: { value: '2028-03-05' } });
    fireEvent.change(field, { target: { value: '0002-03-05' } });
    act(() => {
      fireEvent.change(field, { target: { value: '' } });
      // In the event itself, before anything is drawn: what sends next reads the page as it is.
      expect(told.mock.calls).toEqual([['2028-03-04'], ['2028-03-05'], ['']]);
    });
    expect(told).toHaveBeenCalledTimes(3);
  });

  it('get the first and last day, and the minutes’ step', () => {
    renderForm(
      <>
        <DayField name="day" label="First day" min="2027-01-01" max="2027-12-31" />
        <TimeField name="time" label="Time" step={15} />
      </>,
    );
    const day = screen.getByLabelText('First day') as HTMLInputElement;
    expect([day.min, day.max]).toEqual(['2027-01-01', '2027-12-31']);
    expect((screen.getByLabelText('Time') as HTMLInputElement).step).toBe('900');
  });
});

describe('the calendar', () => {
  it('opens at the day, gives another, and greys out what is before the first', async () => {
    mouse();
    const form = renderForm(<DayField name="day" label="First day" defaultValue="2027-03-04" min="2027-03-02" />);
    fireEvent.click(screen.getByRole('button', { name: /^Choose date/ }));
    const calendar = await screen.findByRole('dialog');
    expect((within(calendar).getByRole('gridcell', { name: '1' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(calendar).getByRole('gridcell', { name: '12' }));
    await waitFor(() => expect(dayOf(screen.getByLabelText('First day'))).toBe('2027-03-12'));
    form.save();
    await waitFor(() => expect(form.sent).toEqual([{ day: '2027-03-12' }]));
  });

  it('starts at today in the page’s zone, and its week as the place’s does', async () => {
    mouse();
    // Just after midnight on April 1 in Kiritimati (UTC+14): still March 31 in Berlin and in UTC.
    vi.useFakeTimers({ now: Date.UTC(2027, 2, 31, 10, 30), toFake: ['Date'] });
    renderForm(<DayField name="day" label="First day" />, { tag: 'en-GB', zone: 'Pacific/Kiritimati' });
    fireEvent.click(screen.getByRole('button', { name: /^Choose date/ }));
    const calendar = await screen.findByRole('dialog');
    expect(within(calendar).getByText('April 2027')).toBeTruthy();
    expect(within(calendar).getByRole('gridcell', { current: 'date' }).textContent).toBe('1');
    expect(within(calendar).getAllByRole('columnheader')[1]?.getAttribute('aria-label')).toBe('Monday');
  });
});
