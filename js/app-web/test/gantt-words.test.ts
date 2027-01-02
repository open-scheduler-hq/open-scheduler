/**
 * A plan's own words for its tasks, groups and milestones (M12 spec §4.4): every text of the product takes them as they
 * were typed, in both languages, and what its own fields and its history say.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import { createAppTranslator } from '../src/i18n';
import de from '../src/i18n/de.json';
import en from '../src/i18n/en.json';
import type { HistoryEntry, Plan } from '../src/products/gantt/data';
import {
  changedBesides,
  historyLines,
  ownText,
  settingsTotals,
  TERMS,
  type Words,
  withWords,
} from '../src/products/gantt/words';
import { STATUSES, settingsOut, taskId, taskOut } from './gantt';

type Element = ReturnType<typeof parse>[number];

/** What a text says itself, without what is put into it. */
function literals(elements: Element[]): string[] {
  return elements.flatMap((element) => {
    if (element.type === 0 /* literal */) return [element.value];
    const inside = 'options' in element ? Object.values(element.options).map((option) => option.value) : [];
    return inside.flatMap(literals);
  });
}

const words = (language: 'en' | 'de', own: Plan['settings']['words'] = {}): Words => ({
  t: withWords(createAppTranslator(language).t, language, own),
  tag: language,
  unit: 'day',
  zone: 'UTC',
  today: '2027-03-10',
});

/** The texts that say one of the plan's words: `{task}`, `{tasks}`, … */
const WITH_WORDS = Object.entries(en as Record<string, string>).flatMap(([key, text]) =>
  key.startsWith('app.gantt.') && TERMS.some((term) => text.includes(`{${term}}`)) ? [key] : [],
);

/**
 * Those of them that stand in a function of `source` whose `t` is that of `useI18n`, which knows none of the words.
 * Under another name it is only what `withWords` is given.
 */
function readPlainly(source: string): string[] {
  const functions = source.split(/\n(?=(?:export )?(?:async )?(?:function|const) )/);
  const plain = functions.filter((each) => /\{[^{}]*\bt\b(?!:)[^{}]*\} = useI18n\(\)/.test(each));
  return plain.flatMap((each) => {
    const begun = [...each.matchAll(/`(app\.gantt\.[^`$]*)\$\{/g)].map(([, start = '']) => start);
    return WITH_WORDS.filter((key) => each.includes(`'${key}'`) || begun.some((start) => key.startsWith(start)));
  });
}

/** What names our own words, and the list of all plans, which have words of their own each. */
const OURS = /^app\.gantt\.(word\.|plans\.nextMilestone$|settings\.words\.example$)/;

describe('the texts of a plan', () => {
  it.each([
    ['en', en, /\b(task|group|milestone)s?\b/i],
    ['de', de, /aufgabe|gruppe|meilenstein/i],
  ] as const)('leave the names of tasks, groups and milestones to the plan (%s)', (_, texts, ours) => {
    const said = Object.entries(texts as Record<string, string>).filter(
      ([key, text]) =>
        key.startsWith('app.gantt.') && !OURS.test(key) && literals(parse(text)).some((each) => ours.test(each)),
    );
    expect(said).toEqual([]);
  });

  it('say ours until the plan has words of its own, and those as they were typed', () => {
    const ours = words('en').t;
    expect(ours('app.gantt.task.add')).toBe('Add task');
    expect(ours('app.gantt.task.caption')).toBe('Tasks');
    expect(ours('app.gantt.chart.deleted', { count: 3, name: 'Dig' })).toBe('3 tasks deleted.');
    const own = words('en', { task: 'activity', tasks: 'activities' }).t;
    expect(own('app.gantt.task.add')).toBe('Add activity');
    expect(own('app.gantt.task.caption')).toBe('Activities');
    expect(own('app.gantt.chart.deleted', { count: 3, name: 'Dig' })).toBe('3 activities deleted.');
    expect(own('app.gantt.total')).toBe('Total in groups');
  });

  it('need no case of a German word, and no article', () => {
    const own = words('de', { task: 'Schritt', tasks: 'Schritte', group: 'Abschnitt', milestone: 'Tor' }).t;
    expect(own('app.gantt.task.add')).toBe('Schritt hinzufügen');
    expect(own('app.gantt.dialog.group')).toBe('Die Schritte darin bestimmen Termine und Fortschritt.');
    expect(own('app.gantt.plan.deleteQuestion', { name: 'Haus' })).toContain(
      'Damit gehen Schritte und Verlauf verloren',
    );
    expect(own('app.gantt.history.moreTasks', { count: 1 })).toBe('Und noch 1 Schritt.');
  });

  it('with a word of the plan’s in them are read through the plan’s words, as the plain `t` knows none', () => {
    const src = join(import.meta.dirname, '..', 'src');
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file));
    expect(files.flatMap((file) => readPlainly(readFileSync(join(src, file), 'utf8')))).toEqual([]);
    // What it would find:
    const page = (bound: string, read: string) =>
      `function A() {}\n\nexport function B() {\n  ${bound}\n  ${read}\n}\n`;
    const [add, ask] = ["t(one ? 'app.close' : 'app.gantt.task.add');", 't(`app.gantt.dialog.add.$' + '{side}`);'];
    expect(readPlainly(page('const { t, tag } = useI18n();', add))).toEqual(['app.gantt.task.add']);
    expect(readPlainly(page('const { t } = useI18n();', ask))).toHaveLength(2);
    expect(readPlainly(page('const { t } = props.words;', add))).toEqual([]);
  });

  it('let what a text is given itself win over the plan’s word of that name', () => {
    expect(words('en').t('app.gantt.history.changed', { name: '“A”', changes: 'x', task: 'no' })).toBe(
      'Changed “A”: x.',
    );
  });
});

const FIELDS: Plan['settings']['fields'] = [
  { key: 'cost', label: 'Cost', type: 'number' },
  { key: 'ready', label: 'Ready', type: 'boolean' },
  { key: 'due', label: 'Delivery', type: 'date' },
  {
    key: 'size',
    label: 'Size',
    type: 'select',
    options: [
      { value: 's', label: 'Small' },
      { value: 'l', label: 'Large' },
    ],
  },
  {
    key: 'tags',
    label: 'Tags',
    type: 'select',
    multiple: true,
    options: [
      { value: 'a', label: 'Roof' },
      { value: 'b', label: 'Wall' },
    ],
  },
  { key: 'place', label: 'Place', type: 'text' },
];
const [COST, READY, DUE, SIZE, TAGS, PLACE] = FIELDS as [
  (typeof FIELDS)[number],
  (typeof FIELDS)[number],
  (typeof FIELDS)[number],
  (typeof FIELDS)[number],
  (typeof FIELDS)[number],
  (typeof FIELDS)[number],
];

describe('the plan’s own fields', () => {
  it('are written as people read them', () => {
    const english = words('en');
    expect(ownText(english, COST, 2400.5)).toBe('2,400.5');
    expect(ownText(words('de'), COST, 2400.5)).toBe('2.400,5');
    expect(ownText(english, READY, true)).toBe('Yes');
    expect(ownText(english, READY, false)).toBe('No');
    expect(ownText(english, DUE, '2027-03-04')).toBe('Mar 4, 2027');
    expect(ownText(english, SIZE, 'l')).toBe('Large');
    expect(ownText(english, SIZE, 'xl')).toBe('xl');
    expect(ownText(english, TAGS, ['a', 'b'])).toBe('Roof, Wall');
    expect(ownText(english, PLACE, 'Erlangen')).toBe('Erlangen');
    // A value that the field's type doesn't explain is shown as it is, and breaks no page.
    expect(ownText(english, DUE, 'next week')).toBe('next week');
    for (const nothing of [undefined, null, '', []]) expect(ownText(english, PLACE, nothing)).toBe('');
  });

  it('show their totals with what they are', () => {
    const plan = { fields: FIELDS, totals: { cost: 'sum' as const } };
    expect(settingsTotals(words('en'), plan, { cost: 5400 })).toEqual(['Cost: 5,400']);
    expect(settingsTotals(words('en'), { ...plan, totals: { cost: 'average' } }, { cost: 3 })).toEqual([
      'Cost: 3 on average',
    ]);
    expect(settingsTotals(words('de'), { ...plan, totals: { cost: 'max' } }, { cost: 3.5 })).toEqual([
      'Cost: höchster Wert 3,5',
    ]);
    expect(settingsTotals(words('en'), plan, {})).toEqual([]);
  });

  it('show an average with two decimals at most, a small one with three digits, and what was typed with all', () => {
    const plan = { fields: FIELDS, totals: { cost: 'average' as const } };
    const average = (cost: number, language: 'en' | 'de' = 'en') => settingsTotals(words(language), plan, { cost });
    expect(average(550 / 3)).toEqual(['Cost: 183.33 on average']);
    expect(average(550 / 3, 'de')).toEqual(['Cost: im Durchschnitt 183,33']);
    expect(average(-7 / 3)).toEqual(['Cost: -2.33 on average']);
    expect(average(0.1 / 3)).toEqual(['Cost: 0.0333 on average']);
    expect(average(0.99999)).toEqual(['Cost: 1 on average']);
    expect(average(1234567.5)).toEqual(['Cost: 1,234,567.5 on average']);
    expect(average(0)).toEqual(['Cost: 0 on average']);
    expect(settingsTotals(words('en'), { ...plan, totals: { cost: 'max' } }, { cost: 0.12345 })).toEqual([
      'Cost: highest 0.12345',
    ]);
    expect(ownText(words('en'), COST, 0.123456)).toBe('0.123456');
  });

  it('are among what somebody else changed', () => {
    const settings = settingsOut({ fields: FIELDS, statuses: STATUSES });
    const was = taskOut(1, { fields: { cost: 1, size: 's' } });
    const now = taskOut(1, { status: 'doing', fields: { cost: 2000 } });
    expect(changedBesides(words('en'), { direction: 'forward', settings }, was, now)).toBe(
      'status “In progress”, Cost: 2,000, Size: none',
    );
  });
});

describe('the history in words', () => {
  const entry = (more: Partial<HistoryEntry>): HistoryEntry => ({
    id: taskId(600),
    revision: 2,
    created_at: '2027-03-01T10:00:00Z',
    kind: 'edit',
    undoes: null,
    user_id: null,
    user_name: 'Ben',
    own: false,
    tasks: [],
    task_count: 0,
    links: [],
    link_count: 0,
    periods: [],
    period_count: 0,
    plan: [],
    settings: [],
    ...more,
  });
  const lines = (more: Partial<HistoryEntry>, language: 'en' | 'de' = 'en', own = {}) =>
    historyLines(words(language, own), entry(more), false);
  const settings = (...parts: Partial<HistoryEntry['settings'][number]>[]) => ({
    settings: parts.map((part) => ({
      part: 'field' as const,
      key: null,
      name: null,
      change: 'changed' as const,
      fields: [],
      ...part,
    })),
  });

  it('calls a color that was taken away the chart’s own', () => {
    const colored = (before: string | null, after: string | null) =>
      lines({
        period_count: 1,
        periods: [{ id: taskId(1), name: 'Fair', change: 'changed', fields: [{ field: 'color', before, after }] }],
      });
    expect(colored('#c0392b', null)).toEqual(['Changed the period “Fair”: color from #c0392b to the chart’s own.']);
    expect(colored(null, '#c0392b')).toEqual(['Changed the period “Fair”: color from the chart’s own to #c0392b.']);
  });

  it('says a value of the plan’s own field with its name and both values, and a status by its name', () => {
    const task = {
      id: taskId(1),
      name: 'Dig',
      change: 'changed' as const,
      moved: false,
      fields: [
        { field: 'status', before: 'todo', after: 'check', before_label: 'To do', after_label: 'In review' },
        { field: 'field:cost', label: 'Cost', before: 2400, after: 3000 },
        { field: 'field:size', label: 'Size', before: null, after: 'l', after_label: 'Large' },
        { field: 'field:due', label: 'Delivery', before: '2027-03-04', after: null },
        { field: 'field:ready', label: 'Ready', before: null, after: true },
      ],
    };
    expect(lines({ tasks: [task], task_count: 1 })).toEqual([
      'Changed “Dig”: status from “To do” to “In review”; Cost: 2,400 → 3,000; Size: none → Large; ' +
        'Delivery: Mar 4, 2027 → none; Ready: none → yes.',
    ]);
  });

  it('says what became of fields, statuses, totals and words', () => {
    expect(lines(settings({ key: 'cost', name: 'Cost', change: 'added' }))).toEqual(['Added the field “Cost”.']);
    expect(lines(settings({ key: 'cost', name: 'Cost', change: 'deleted' }))).toEqual(['Removed the field “Cost”.']);
    expect(
      lines(
        settings({
          key: 'size',
          name: 'Size',
          fields: [
            { field: 'label', before: 'Width', after: 'Size' },
            { field: 'type', before: 'text', after: 'select' },
            { field: 'options', before: null, after: ['Small', 'Large'] },
            { field: 'multiple', before: false, after: true },
          ],
        }),
      ),
    ).toEqual([
      'Changed the field “Size”: label from “Width” to “Size”; type from Text to Choice list; ' +
        'options from none to “Small, Large”; several values from no to yes.',
    ]);
    expect(lines(settings({ part: 'fields' }, { part: 'statuses' }))).toEqual([
      'Changed the order of the fields.',
      'Changed the order of the statuses.',
    ]);
    expect(
      lines(
        settings(
          { part: 'status', key: 'check', name: 'In review', change: 'added' },
          {
            part: 'status',
            key: 'done',
            name: 'Done',
            fields: [{ field: 'category', before: 'doing', after: 'done' }],
          },
        ),
      ),
    ).toEqual(['Added the status “In review”.', 'Changed the status “Done”: counts as from In progress to Done.']);
    const totals = [{ field: 'field:cost', label: 'Cost', before: null, after: 'sum' }];
    expect(lines(settings({ part: 'totals', fields: totals }))).toEqual(['Changed totals: Cost: none → Sum.']);
    const renamed = [
      { field: 'group', before: null, after: 'Phase' },
      { field: 'milestone', before: 'Gate', after: null },
    ];
    expect(lines(settings({ part: 'words', fields: renamed }))).toEqual([
      'Changed words: “group” → “Phase”; “Gate” → “milestone”.',
    ]);
    const own = [{ field: 'own_tasks', before: true, after: false }];
    expect(lines(settings({ part: 'own_tasks', fields: own }))).toEqual([
      'People can no longer update the status and progress of their own tasks.',
    ]);
  });

  it('calls groups and milestones as the plan does', () => {
    const fields = [
      { field: 'parent', before: null, after: { id: taskId(2), name: 'Build' } },
      { field: 'milestone', before: false, after: true },
      { field: 'group', before: false, after: true },
    ];
    const task = { id: taskId(1), name: 'Dig', change: 'changed' as const, moved: false, fields };
    const [line] = lines({ tasks: [task], task_count: 1 }, 'en', { group: 'phase', milestone: 'gate' });
    expect(line).toBe(
      'Changed “Dig”: phase from the top level to “Build”; gate from no to yes; has tasks in it from no to yes.',
    );
    const ends = { source: { id: taskId(1), name: null }, target: { id: taskId(2), name: 'Build' } };
    const link = { id: taskId(70), change: 'added' as const, fields: [], ...ends };
    expect(lines({ links: [link], link_count: 1 }, 'de', { task: 'Schritt' })).toEqual([
      '1 Schritt mit „Build“ verknüpft.',
    ]);
  });
});
