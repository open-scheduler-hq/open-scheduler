/**
 * The form's Repeat section (M5 spec §7.2): "Doesn't repeat", daily, weekly or monthly with their settings, a rule the
 * choices can't show as text, the end (after N times or on a date), and what to do when some dates collide. It only
 * shows the model's choice and hands the user's changes to it; the model checks and saves.
 */
import { DateField } from '@bryntum/core-community';
import {
  dateFormat,
  firstUntil,
  type OnConflict,
  type Repeat,
  type RepeatEnd,
  ruleText,
  startRepeat,
  type Translator,
  WEEKDAYS,
  type Weekday,
  weekStartDay,
} from '@open-scheduler/core';
import type { FormModel } from './model';
import { everyTexts, invalidInput, type RepeatInput } from './repeat-labels';

type Kind = Repeat['kind'];
const KINDS: readonly Kind[] = ['none', 'daily', 'weekly', 'monthly', 'rule'];
const KIND_TEXTS: Readonly<Record<Kind, string>> = {
  none: 'ui.form.repeat_none',
  daily: 'ui.form.repeat_daily',
  weekly: 'ui.form.repeat_weekly',
  monthly: 'ui.form.repeat_monthly',
  rule: 'ui.form.repeat_rule',
};

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** A date picker's day as `YYYY-MM-DD` (Bryntum's DateField gives local midnight). */
function dayText(value: Date): string {
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

/** `YYYY-MM-DD` as the local midnight the DateField shows. */
function dayDate(text: string): Date {
  const [year, month, day] = text.split('-').map(Number);
  return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
}

interface SectionOptions {
  readonly translator: Translator;
  /** The form's locale tag: weekday names and the picker's first day of the week. */
  readonly locale: string;
  readonly document: Document;
}

export class RepeatSection {
  readonly element: HTMLFieldSetElement;
  readonly #model: FormModel;
  readonly #translator: Translator;
  readonly #document: Document;
  readonly #kind: HTMLSelectElement;
  readonly #everyRow: HTMLLabelElement;
  readonly #every: HTMLInputElement;
  /** "Every" before the interval: it agrees with the number and the unit ("Jede Woche", "Alle 2 Wochen"). */
  readonly #everyText: HTMLSpanElement;
  readonly #unit: HTMLSpanElement;
  readonly #daysRow: HTMLDivElement;
  readonly #days = new Map<Weekday, HTMLInputElement>();
  readonly #monthRow: HTMLLabelElement;
  readonly #monthDay: HTMLInputElement;
  readonly #endsRow: HTMLDivElement;
  readonly #endCount: HTMLInputElement;
  readonly #count: HTMLInputElement;
  readonly #endUntil: HTMLInputElement;
  readonly #until: DateField;
  readonly #ruleRow: HTMLLabelElement;
  readonly #rule: HTMLTextAreaElement;
  readonly #collideRow: HTMLLabelElement;
  readonly #collide: HTMLSelectElement;
  readonly #problem: HTMLParagraphElement;
  readonly #scheduleNote: HTMLParagraphElement;
  /** The last count and end date the user had, so switching the end back and forth keeps them. */
  #lastCount = 10;
  #lastUntil: string | undefined;

  constructor(model: FormModel, options: SectionOptions) {
    this.#model = model;
    this.#translator = options.translator;
    this.#document = options.document;
    const t = (code: string, params?: Record<string, unknown>) => this.#translator.t(code, params);

    this.element = this.#el('fieldset', 'osf-repeat');
    const legend = this.#el('legend');
    legend.textContent = t('ui.form.repeat');

    this.#kind = this.#el('select');
    this.#kind.name = 'repeat';
    this.#kind.setAttribute('aria-label', t('ui.form.repeat'));
    for (const kind of KINDS) {
      const option = this.#el('option');
      option.value = kind;
      option.textContent = t(KIND_TEXTS[kind]);
      this.#kind.append(option);
    }
    this.#kind.addEventListener('change', () => this.#pickKind());

    this.#everyRow = this.#el('label', 'osf-inline');
    this.#everyText = this.#el('span');
    this.#every = this.#number('repeat-interval', 1, 999);
    this.#every.addEventListener('input', () => this.#change({ interval: Number(this.#every.value) }));
    this.#unit = this.#el('span');
    this.#everyRow.append(this.#everyText, this.#every, this.#unit);

    this.#daysRow = this.#el('div', 'osf-inline osf-days');
    this.#daysRow.setAttribute('role', 'group');
    this.#daysRow.setAttribute('aria-label', t('ui.form.repeat_on'));
    const onText = this.#el('span');
    onText.textContent = t('ui.form.repeat_on');
    this.#daysRow.append(onText);
    // Monday 2024-01-01 and the six days after it, named in the user's language.
    const weekday = dateFormat(options.locale, { weekday: 'short', timeZone: 'UTC' });
    WEEKDAYS.forEach((day, index) => {
      const label = this.#el('label', 'osf-check');
      const box = this.#el('input');
      box.type = 'checkbox';
      box.name = 'repeat-day';
      box.value = day;
      box.addEventListener('change', () => this.#pickDays());
      const name = this.#el('span');
      name.textContent = weekday.format(new Date(Date.UTC(2024, 0, 1 + index)));
      label.append(box, name);
      this.#days.set(day, box);
      this.#daysRow.append(label);
    });

    this.#monthRow = this.#el('label', 'osf-inline');
    const monthText = this.#el('span');
    monthText.textContent = t('ui.form.repeat_month_day');
    this.#monthDay = this.#number('repeat-month-day', 1, 31);
    this.#monthDay.addEventListener('input', () => this.#change({ day: Number(this.#monthDay.value) }));
    this.#monthRow.append(monthText, this.#monthDay);

    this.#endsRow = this.#el('div', 'osf-inline osf-ends');
    this.#endsRow.setAttribute('role', 'radiogroup');
    this.#endsRow.setAttribute('aria-label', t('ui.form.repeat_ends'));
    const endsText = this.#el('span');
    endsText.textContent = t('ui.form.repeat_ends');
    const afterLabel = this.#el('label', 'osf-check');
    this.#endCount = this.#radio('repeat-end', 'count');
    const afterText = this.#el('span');
    afterText.textContent = t('ui.form.repeat_after');
    afterLabel.append(this.#endCount, afterText);
    this.#count = this.#number('repeat-count', 1, 500);
    this.#count.setAttribute('aria-label', t('ui.form.repeat_count_label'));
    this.#count.addEventListener('input', () => this.#end({ count: Number(this.#count.value) }));
    const timesText = this.#el('span');
    timesText.textContent = t('ui.form.repeat_times');
    const onLabel = this.#el('label', 'osf-check');
    this.#endUntil = this.#radio('repeat-end', 'until');
    const onDateText = this.#el('span');
    onDateText.textContent = t('ui.form.repeat_on_date');
    onLabel.append(this.#endUntil, onDateText);
    const untilHolder = this.#el('div', 'osf-cell');
    this.#endsRow.append(endsText, afterLabel, this.#count, timesText, onLabel, untilHolder);
    this.#endCount.addEventListener('change', () => this.#end({ count: this.#lastCount }));
    this.#endUntil.addEventListener('change', () =>
      this.#end({ until: this.#lastUntil ?? firstUntil(this.#model.draft.start, this.#model.seriesZone) }),
    );
    // Named through `ariaLabel`: Bryntum renders the input again on a change, dropping attributes set on it.
    this.#until = new DateField({
      appendTo: untilHolder,
      cls: 'osf-date',
      clearable: false,
      ariaLabel: t('ui.form.repeat_until_label'),
      weekStartDay: weekStartDay(options.locale),
      onChange: ({ value, userAction }: { value: unknown; userAction?: boolean }) => {
        if (userAction && value instanceof Date) this.#end({ until: dayText(value) });
      },
    });

    this.#ruleRow = this.#el('label', 'osf-field');
    const ruleText = this.#el('span');
    ruleText.textContent = t('ui.form.repeat_rule_text');
    this.#rule = this.#el('textarea');
    this.#rule.name = 'repeat-rule';
    this.#rule.rows = 2;
    this.#rule.spellcheck = false;
    this.#rule.addEventListener('input', () => this.#model.setRepeat({ kind: 'rule', text: this.#rule.value.trim() }));
    this.#ruleRow.append(ruleText, this.#rule);

    this.#collideRow = this.#el('label', 'osf-field');
    const collideText = this.#el('span');
    collideText.textContent = t('ui.form.repeat_collide');
    this.#collide = this.#el('select');
    this.#collide.name = 'on-conflict';
    for (const [value, code] of [
      ['fail', 'ui.form.repeat_fail'],
      ['skip', 'ui.form.repeat_skip'],
    ] as const) {
      const option = this.#el('option');
      option.value = value;
      option.textContent = t(code);
      this.#collide.append(option);
    }
    this.#collide.addEventListener('change', () =>
      this.#model.setOnConflict(this.#collide.value === 'skip' ? 'skip' : ('fail' satisfies OnConflict)),
    );
    this.#collideRow.append(collideText, this.#collide);

    this.#problem = this.#el('p', 'osf-error');
    this.#problem.id = 'osf-repeat-error';
    this.#scheduleNote = this.#el('p', 'osf-warning');
    this.#scheduleNote.textContent = t('ui.form.schedule_note');
    for (const input of [this.#every, this.#monthDay, this.#count, this.#rule]) {
      input.setAttribute('aria-describedby', this.#problem.id);
    }

    this.element.append(
      legend,
      this.#kind,
      this.#everyRow,
      this.#daysRow,
      this.#monthRow,
      this.#ruleRow,
      this.#endsRow,
      this.#collideRow,
      this.#problem,
      this.#scheduleNote,
    );
    this.sync();
  }

  /** The model's choice, on the controls; a control the user is typing in keeps its text. */
  sync(): void {
    const model = this.#model;
    this.element.hidden = !model.showRepeat;
    if (!model.showRepeat) return;
    const repeat = model.repeat;
    const readOnly = model.readOnly;
    const t = (code: string, params?: Record<string, unknown>) => this.#translator.t(code, params);
    this.#kind.value = repeat.kind;
    const none = this.#kind.querySelector<HTMLOptionElement>('option[value="none"]');
    if (none) none.hidden = none.disabled = model.isSeries; // a series keeps repeating
    const repeats = repeat.kind !== 'none';
    const settings = repeat.kind === 'daily' || repeat.kind === 'weekly' || repeat.kind === 'monthly';
    this.#everyRow.hidden = repeat.kind !== 'daily' && repeat.kind !== 'weekly';
    this.#daysRow.hidden = repeat.kind !== 'weekly';
    this.#monthRow.hidden = repeat.kind !== 'monthly';
    this.#ruleRow.hidden = repeat.kind !== 'rule';
    this.#endsRow.hidden = !settings;
    this.#collideRow.hidden = !repeats;
    if (repeat.kind === 'daily' || repeat.kind === 'weekly') {
      this.#show(this.#every, String(repeat.interval));
      const texts = everyTexts(repeat.kind, repeat.interval, t);
      this.#everyText.textContent = texts.every;
      this.#unit.textContent = texts.unit;
    }
    if (repeat.kind === 'weekly') {
      for (const [day, box] of this.#days) box.checked = repeat.days.includes(day);
    }
    if (repeat.kind === 'monthly') this.#show(this.#monthDay, String(repeat.day));
    if (repeat.kind === 'rule') this.#show(this.#rule, repeat.text);
    if (settings) {
      const end = repeat.end;
      const byCount = 'count' in end;
      this.#endCount.checked = byCount;
      this.#endUntil.checked = !byCount;
      if (byCount) {
        this.#lastCount = end.count;
        this.#show(this.#count, String(end.count));
      } else {
        this.#lastUntil = end.until;
        const shown = this.#until.value;
        if (!(shown instanceof Date) || dayText(shown) !== end.until) this.#until.value = dayDate(end.until);
      }
      this.#count.disabled = readOnly || !byCount;
      this.#until.disabled = readOnly || byCount;
    }
    this.#collide.value = model.onConflict;
    this.#kind.disabled = readOnly;
    this.#every.disabled = readOnly;
    this.#monthDay.disabled = readOnly;
    this.#endCount.disabled = readOnly;
    this.#endUntil.disabled = readOnly;
    this.#collide.disabled = readOnly;
    this.#rule.readOnly = readOnly;
    for (const box of this.#days.values()) box.disabled = readOnly;
    const problem = repeats ? model.repeatProblem : undefined;
    this.#problem.hidden = problem === undefined;
    this.#problem.textContent = problem === undefined ? '' : t(problem);
    // Only the input the problem is about is marked, so a screen reader names the one to fix.
    const invalid = invalidInput(problem);
    const inputs: Readonly<Record<RepeatInput, HTMLElement>> = {
      every: this.#every,
      monthDay: this.#monthDay,
      count: this.#count,
      rule: this.#rule,
    };
    for (const [name, input] of Object.entries(inputs)) {
      if (name === invalid) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
    this.#scheduleNote.hidden = !model.scheduleNote;
  }

  /** Closes the end date's picker if it's open; whether it was. */
  closePicker(): boolean {
    if (!this.#until.element.classList.contains('b-open')) return false;
    this.#until.hidePicker();
    return true;
  }

  destroy(): void {
    this.#until.destroy();
  }

  #pickKind(): void {
    const model = this.#model;
    const kind = this.#kind.value as Kind;
    const current = model.repeat;
    if (kind === current.kind) return;
    if (kind === 'none') {
      model.setRepeat({ kind: 'none' });
      return;
    }
    if (kind === 'rule') {
      // The text starts as the rule the choice gave, so the user edits it rather than starting over.
      model.setRepeat({
        kind: 'rule',
        text: ruleText(current) ?? ruleText(startRepeat('rule', model.draft.start, model.seriesZone)) ?? '',
      });
      return;
    }
    const fresh = startRepeat(kind, model.draft.start, model.seriesZone);
    const end = 'end' in current ? current.end : undefined;
    model.setRepeat(end && fresh.kind !== 'none' && fresh.kind !== 'rule' ? { ...fresh, end } : fresh);
  }

  #pickDays(): void {
    const days = WEEKDAYS.filter((day) => this.#days.get(day)?.checked);
    this.#change({ days });
  }

  /** A change to the choice's settings, kept on its kind. */
  #change(part: { interval?: number; days?: readonly Weekday[]; day?: number }): void {
    const repeat = this.#model.repeat;
    const interval = part.interval === undefined ? {} : { interval: part.interval };
    if (repeat.kind === 'daily') this.#model.setRepeat({ ...repeat, ...interval });
    else if (repeat.kind === 'weekly')
      this.#model.setRepeat({ ...repeat, ...interval, ...(part.days ? { days: part.days } : {}) });
    else if (repeat.kind === 'monthly' && part.day !== undefined) this.#model.setRepeat({ ...repeat, day: part.day });
  }

  #end(end: RepeatEnd): void {
    const repeat = this.#model.repeat;
    if (repeat.kind === 'daily' || repeat.kind === 'weekly' || repeat.kind === 'monthly') {
      this.#model.setRepeat({ ...repeat, end });
    }
  }

  /** Puts `value` in a control unless the user is typing in it. */
  #show(control: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    if (control.value === value) return;
    const root = control.getRootNode();
    const focused = root instanceof ShadowRoot || root instanceof Document ? root.activeElement === control : false;
    if (!focused) control.value = value;
  }

  #number(name: string, min: number, max: number): HTMLInputElement {
    const input = this.#el('input');
    input.type = 'number';
    input.name = name;
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.inputMode = 'numeric';
    return input;
  }

  #radio(name: string, value: string): HTMLInputElement {
    const input = this.#el('input');
    input.type = 'radio';
    input.name = name;
    input.value = value;
    return input;
  }

  #el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
    const element = this.#document.createElement(tag);
    if (className) element.className = className;
    return element;
  }
}
