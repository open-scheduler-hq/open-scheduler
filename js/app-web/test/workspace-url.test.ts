import { describe, expect, it } from 'vitest';
import { readWorkspaceUrl, writeWorkspaceUrl } from '../src/pages/workspace-url';

const read = (query: string, narrow = false) => readWorkspaceUrl(new URLSearchParams(query), narrow);

describe('the workspace page’s address', () => {
  it('opens the timeline on a wide screen and the calendar on a narrow one', () => {
    expect(read('')).toEqual({ view: 'timeline', scale: null, date: null });
    expect(read('', true)).toEqual({ view: 'calendar', scale: null, date: null });
    expect(read('view=list', true)).toEqual({ view: 'list', scale: null, date: null });
  });

  it("keeps a scale of the view's and a real date", () => {
    expect(read('view=timeline&scale=month&date=2026-12-14')).toEqual({
      view: 'timeline',
      scale: 'month',
      date: '2026-12-14',
    });
    expect(read('view=calendar&scale=agenda&date=2024-02-29')).toEqual({
      view: 'calendar',
      scale: 'agenda',
      date: '2024-02-29',
    });
  });

  it('drops what it cannot read', () => {
    expect(read('view=gantt&scale=decade&date=2026-13-40')).toEqual({ view: 'timeline', scale: null, date: null });
    expect(read('view=timeline&scale=agenda&date=2025-02-29')).toEqual({ view: 'timeline', scale: null, date: null });
    expect(read('view=list&scale=week&date=2026-12-14')).toEqual({ view: 'list', scale: null, date: null });
  });

  it('writes what it reads, and nothing but the view for the list', () => {
    for (const query of ['view=timeline', 'view=calendar&scale=week&date=2026-12-14', 'view=timeline&scale=year']) {
      expect(writeWorkspaceUrl(read(query)).toString()).toBe(query);
    }
    expect(writeWorkspaceUrl({ view: 'list', scale: 'week', date: '2026-12-14' }).toString()).toBe('view=list');
  });
});
