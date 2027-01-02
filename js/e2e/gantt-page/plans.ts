/** The plans of the plain page: a small one to read, one of times, and one of 1,000 tasks that is meant to hurt. */
import type { GanttLink, GanttPeriod, GanttTask } from '@open-scheduler/elements/gantt';

export interface PagePlan {
  unit: 'day' | 'time';
  today: string;
  tasks: GanttTask[];
  links: GanttLink[];
  periods: GanttPeriod[];
}

const DAY_MS = 86_400_000;
const BASE = Date.UTC(2027, 1, 1);
const dayAt = (n: number) => new Date(BASE + n * DAY_MS).toISOString().slice(0, 10);

function task(id: string, parentId: string | null, name: string, more: Partial<GanttTask> = {}): GanttTask {
  return {
    id,
    parentId,
    name,
    milestone: false,
    group: false,
    start: null,
    end: null,
    duration: 0,
    progress: 0,
    critical: false,
    late: false,
    parked: false,
    editable: true,
    color: null,
    deadline: null,
    ...more,
  };
}

/** `length` days from the day `at`, counted from 1 February 2027; without a length a milestone. */
function days(at: number, length: number): Partial<GanttTask> {
  return { start: dayAt(at), end: dayAt(at + length), duration: length, milestone: length === 0 };
}

const link = (id: string, source: string, target: string, more: Partial<GanttLink> = {}): GanttLink => ({
  id,
  source,
  target,
  type: 'fs',
  lag: 0,
  broken: false,
  ...more,
});

export function small(): PagePlan {
  return {
    unit: 'day',
    today: '2027-02-10',
    tasks: [
      task('design', null, 'Design', { ...days(0, 15), group: true, progress: 60, critical: true }),
      task('concept', 'design', 'Concept', { ...days(0, 5), progress: 100, critical: true, cells: { owner: 'ada' } }),
      task('screens', 'design', 'Screens', {
        ...days(5, 10),
        progress: 40,
        critical: true,
        deadline: '2027-02-17',
        cells: { owner: 'grace', cost: '2400' },
      }),
      task('approved', 'design', 'Approved', { ...days(15, 0), critical: true }),
      task('build', null, 'Build', { ...days(15, 21), group: true }),
      task('pages', 'build', 'Pages <img src=x onerror="window.hacked=1">', {
        ...days(15, 14),
        critical: true,
        cells: { owner: 'ada', cost: '9800.5' },
      }),
      task('texts', 'build', 'Texts', { ...days(17, 7), progress: 20, color: '#2e7d32' }),
      task('tests', 'build', 'Tests', { ...days(23, 10), late: true, deadline: '2027-03-01' }),
      task('idea', 'build', 'Old idea', { ...days(25, 6), parked: true }),
      task('open', 'build', 'No dates yet'),
      task('held', null, 'Held by others', { ...days(30, 6), editable: false }),
      task('live', null, 'Go live', { ...days(36, 0), critical: true }),
    ],
    links: [
      link('l1', 'concept', 'screens'),
      link('l2', 'screens', 'approved'),
      link('l3', 'approved', 'pages'),
      link('l4', 'texts', 'tests', { lag: 2, broken: true }),
      link('l5', 'build', 'live'),
    ],
    // As long as "Pages" and as "Texts", whose bars show where they are to be.
    periods: [
      { id: 'closed', name: 'Site closed', color: '#1565c0', start: dayAt(15), end: dayAt(29) },
      { id: 'fair', name: 'Trade fair <b>', color: '#fdd835', start: dayAt(17), end: dayAt(24) },
    ],
  };
}

/** Berlin's evening and the night in which its clocks go forward. */
export function times(): PagePlan {
  const at = (start: string, end: string): Partial<GanttTask> => ({
    start,
    end,
    duration: (Date.parse(end) - Date.parse(start)) / 60_000,
  });
  return {
    unit: 'time',
    today: '2027-03-27T20:00:00Z',
    tasks: [
      task('show', null, 'Show', { ...at('2027-03-27T17:00:00Z', '2027-03-28T04:00:00Z'), group: true }),
      task('doors', 'show', 'Doors', at('2027-03-27T17:00:00Z', '2027-03-27T18:30:00Z')),
      task('concert', 'show', 'Concert', at('2027-03-27T18:30:00Z', '2027-03-27T21:15:00Z')),
      task('strike', 'show', 'Strike', at('2027-03-28T00:00:00Z', '2027-03-28T04:00:00Z')),
    ],
    links: [link('t1', 'doors', 'concert'), link('t2', 'concert', 'strike')],
    periods: [
      { id: 'noise', name: 'Loud', color: '#c62828', start: '2027-03-27T18:30:00Z', end: '2027-03-27T21:15:00Z' },
      { id: 'night', name: 'Night', color: '#283593', start: '2027-03-28T00:00:00Z', end: '2027-03-28T04:00:00Z' },
    ],
  };
}

/** The same numbers on every run. */
function dice(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
}

/**
 * 1,000 tasks in 4 levels (155 groups) with 1,500 links of all four types. One group in three isn't where its tasks
 * are, and many links are broken, so anything that calculates would move them. Its 20 periods overlap now and then.
 */
export function big(): PagePlan {
  const roll = dice(7);
  const tasks: GanttTask[] = [];
  const leaves: GanttTask[] = [];
  for (let i = 0; i < 155; i++) {
    const [level, parentId] =
      i < 5 ? [1, null] : i < 30 ? [2, `g${Math.floor((i - 5) / 5)}`] : [3, `g${5 + Math.floor((i - 30) / 5)}`];
    const names = ['', 'Phase', 'Package', 'Step'];
    tasks.push(task(`g${i}`, parentId, `${names[level]} ${i + 1}`, { ...days(roll(200), 5 + roll(20)), group: true }));
  }
  for (let i = 0; i < 845; i++) {
    const at = Math.floor(i / 3) + roll(20);
    const length = roll(15) === 0 ? 0 : 1 + roll(14);
    const leaf = task(`t${i}`, `g${30 + Math.floor((i * 125) / 845)}`, `Task ${i}`, {
      ...days(at, length),
      progress: length === 0 || roll(3) > 0 ? 0 : roll(101),
      critical: roll(6) === 0,
      late: roll(25) === 0,
      parked: roll(40) === 0,
      deadline: roll(9) === 0 ? dayAt(at + length + roll(9)) : null,
    });
    leaves.push(leaf);
    tasks.push(leaf);
  }
  const links = new Map<string, GanttLink>();
  while (links.size < 1500) {
    const from = roll(844);
    const to = Math.min(844, from + 1 + roll(12));
    const type = (['fs', 'fs', 'fs', 'fs', 'ss', 'ff', 'sf'] as const)[roll(7)] ?? 'fs';
    const id = `t${from}>t${to}`;
    links.set(id, link(id, `t${from}`, `t${to}`, { type, broken: roll(50) === 0 }));
  }
  const colors = ['#1565c0', '#2e7d32', '#f9a825', '#c62828'];
  const periods = Array.from({ length: 20 }, (_, i) => ({
    id: `p${i}`,
    name: `Period ${i + 1}`,
    color: colors[i % colors.length] ?? null,
    start: dayAt(i * 14),
    end: dayAt(i * 14 + 3 + roll(20)),
  }));
  return { unit: 'day', today: '2027-02-10', tasks, links: [...links.values()], periods };
}
