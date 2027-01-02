/** What is drawn in and beside a bar (M12 spec §5.1): plain parts with texts, never HTML. */
import { describe, expect, it } from 'vitest';
import { type BarContext, barLabel, barLook, type Part, safeColor } from '../src/gantt/bars';
import { close, english, german, task } from './gantt-fixtures';

const NASTY = '<img src=x onerror="window.hacked=1">';

const context = (more: Partial<BarContext> = {}): BarContext => ({
  clock: { unit: 'day', zone: 'UTC' },
  translator: english,
  showCritical: true,
  broken: false,
  pending: false,
  left: 100,
  right: 150,
  /** 10 px a day from 1 March. */
  x: (text) => 100 + ((Date.parse(text) - Date.parse('2027-03-01')) / 86_400_000) * 10,
  ...more,
});

function all(parts: readonly Part[]): Part[] {
  return parts.flatMap((part) => [part, ...all(part.children ?? [])]);
}
const find = (parts: readonly Part[], name: string) =>
  all(parts).find((part) => part.className?.split(' ').includes(name));
const texts = (parts: readonly Part[]) => all(parts).flatMap((part) => (part.text ? [part.text] : []));

describe('a bar', () => {
  it('has its name beside it, or the host’s label', () => {
    expect(texts(barLook(task('a'), context()).parts)).toEqual(['A']);
    expect(texts(barLook(task('a', { label: 'A (Ada)' }), context()).parts)).toEqual(['A (Ada)']);
  });

  it('holds a name as text, never as HTML', () => {
    const { parts } = barLook(task('a', { name: NASTY, deadline: '2027-03-08' }), context({ broken: true }));
    expect(texts(parts)).toContain(NASTY);
    for (const part of all(parts)) expect(part).not.toHaveProperty('html');
    expect(JSON.stringify(parts.map(({ text: _, ...rest }) => rest))).not.toContain('"html"');
  });

  it('shows how much is done, but not for a milestone', () => {
    expect(find(barLook(task('a', { progress: 40 }), context()).parts, 'osg-done')?.style).toEqual({ width: '40%' });
    expect(find(barLook(task('a'), context()).parts, 'osg-done')).toBe(undefined);
    expect(find(barLook(task('m', { milestone: true, progress: 100 }), context()).parts, 'osg-done')).toBe(undefined);
  });

  it('tells critical, late and broken by an icon and a word beside the color', () => {
    const { parts, classes } = barLook(task('a', { critical: true, late: true }), context({ broken: true }));
    expect(classes).toEqual(expect.arrayContaining(['osg-critical', 'osg-late', 'osg-broken']));
    expect(texts(parts)).toEqual(['A', 'Critical', 'Late', 'Link broken']);
    expect(all(parts).filter((part) => part.className?.includes('osg-icon'))).toHaveLength(3);
  });

  it('keeps the critical path to itself until it’s asked for', () => {
    const { parts, classes } = barLook(task('a', { critical: true }), context({ showCritical: false }));
    expect(classes).not.toContain('osg-critical');
    expect(texts(parts)).toEqual(['A']);
  });

  it('marks a parked task, one that waits and a group', () => {
    expect(barLook(task('a', { parked: true }), context()).classes).toContain('osg-parked');
    expect(texts(barLook(task('a', { parked: true }), context()).parts)).toEqual(['A', 'Parked']);
    expect(barLook(task('a'), context({ pending: true })).classes).toContain('osg-pending');
    expect(barLook(task('a', { group: true }), context()).classes).toContain('osg-group');
  });

  it('is greyed when its row is only there for what is below it', () => {
    expect(barLook(task('a', { group: true, dimmed: true }), context()).classes).toContain('osg-dimmed');
    expect(barLook(task('a', { group: true }), context()).classes).not.toContain('osg-dimmed');
  });

  it('has its deadline at the end of that day, seen from the bar’s start', () => {
    const mark = find(barLook(task('a', { deadline: '2027-03-08' }), context()).parts, 'osg-deadline');
    expect(mark?.style).toEqual({ insetInlineStart: '80px' });
    const late = barLook(task('a', { deadline: '2027-03-03', late: true }), context()).parts;
    expect(find(late, 'osg-deadline')?.className).toContain('osg-missed');
  });

  it('has its name behind a deadline that stands close after it', () => {
    const at = (deadline: string) =>
      find(barLook(task('a', { deadline }), context()).parts, 'osg-beside')?.style?.insetInlineStart;
    expect(at('2027-03-08')).toBe('88px'); // the deadline is 80 px from the bar's start
    expect(at('2027-03-03')).toBe(undefined);
    expect(at('2027-05-08')).toBe(undefined);
  });

  it('takes the plan’s own color, and only a color', () => {
    expect(barLook(task('a', { color: '#1565c0' }), context()).color).toBe('#1565c0');
    expect(barLook(task('a', { color: 'url(https://example.com/x)' }), context()).color).toBe(undefined);
    for (const good of ['#abc', '#1565c0', 'teal', 'rgb(1 2 3)', 'rgba(1,2,3,.5)', 'hsl(120deg 50% 40%)']) {
      expect(safeColor(good)).toBe(good);
    }
    for (const bad of ['', null, 'red;background:url(x)', 'var(--x)', 'rgb(url(x))', '<b>']) {
      expect(safeColor(bad)).toBe(undefined);
    }
  });
});

describe('a bar’s name for a screen reader', () => {
  it('says when, how far and what is wrong', () => {
    const bar = task('a', { progress: 40, critical: true, late: true, deadline: '2027-03-03' });
    expect(close(barLabel(bar, context({ broken: true })))).toBe(
      'A, 1–5 Mar 2027, 40% done, Deadline 3 Mar 2027, Critical, Late, Link broken',
    );
    expect(close(barLabel(bar, context({ translator: german })))).toMatch(/^A, 1\.–5\. März 2027, 40\s%.*Kritisch/);
  });
});
