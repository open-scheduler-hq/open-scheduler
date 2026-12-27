import { describe, expect, it } from 'vitest';
import { readWorkspaceUrl, WORKSPACE_VIEWS, type WorkspaceView, writeWorkspaceUrl } from '../src/pages/workspace-url';

const read = (query: string, narrow = false) => readWorkspaceUrl(new URLSearchParams(query), narrow);

describe('the workspace page’s address', () => {
  it('opens the timeline on a wide screen and the calendar on a narrow one', () => {
    expect(read('')).toEqual({ view: 'timeline', scale: null, date: null });
    expect(read('', true)).toEqual({ view: 'calendar', scale: null, date: null });
    expect(read('view=list', true)).toEqual({ view: 'list', scale: null, date: null });
  });

  it('starts at the workspace’s default view when the address names none', () => {
    const at = (query: string, start: 'timeline' | 'calendar' | 'list' | null, narrow = false) =>
      readWorkspaceUrl(new URLSearchParams(query), narrow, start).view;
    expect(at('', 'list')).toBe('list');
    expect(at('', 'calendar')).toBe('calendar');
    expect(at('view=timeline', 'list')).toBe('timeline');
    expect(at('', null)).toBe('timeline');
    // A narrow screen keeps the calendar over a default timeline; the other defaults stand.
    expect(at('', 'timeline', true)).toBe('calendar');
    expect(at('', 'list', true)).toBe('list');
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

  it('keeps whose bookings the calendar shows, and only the calendar', () => {
    expect(read('view=calendar&resources=r-1,r-2').resources).toEqual(['r-1', 'r-2']);
    expect(read('view=calendar&resources=,r-1,,r-1').resources).toEqual(['r-1']);
    for (const query of ['view=calendar', 'view=calendar&resources=', 'view=timeline&resources=r-1', 'view=list'])
      expect(read(query)).not.toHaveProperty('resources');
    expect(writeWorkspaceUrl(read('view=calendar&scale=week&resources=r-1,r-2')).get('resources')).toBe('r-1,r-2');
    const state = { view: 'timeline', scale: null, date: null, resources: ['r-1'] } as const;
    expect(writeWorkspaceUrl(state).toString()).toBe('view=timeline');
    expect(writeWorkspaceUrl({ ...state, view: 'calendar', resources: [] }).toString()).toBe('view=calendar');
  });

  it('knows Today only where the workspace offers it, and a narrow screen starts there', () => {
    const today: readonly WorkspaceView[] = [...WORKSPACE_VIEWS, 'today'];
    const at = (query: string, narrow: boolean, offered: readonly WorkspaceView[]) =>
      readWorkspaceUrl(new URLSearchParams(query), narrow, null, offered).view;
    expect(at('view=today', false, WORKSPACE_VIEWS)).toBe('timeline');
    expect(at('view=today', false, today)).toBe('today');
    expect(at('', true, today)).toBe('today');
    expect(at('', false, today)).toBe('timeline');
    expect(at('', true, WORKSPACE_VIEWS)).toBe('calendar');
    expect(readWorkspaceUrl(new URLSearchParams('view=today&scale=week&date=2026-12-14'), false, null, today)).toEqual({
      view: 'today',
      scale: null,
      date: null,
    });
    expect(writeWorkspaceUrl({ view: 'today', scale: 'week', date: '2026-12-14' }).toString()).toBe('view=today');
  });

  it('opens the calendar for a timeline on a narrow screen though only the timeline is offered (a product’s page)', () => {
    expect(readWorkspaceUrl(new URLSearchParams(''), true, 'timeline', ['timeline']).view).toBe('calendar');
    expect(readWorkspaceUrl(new URLSearchParams('scale=week'), true, 'timeline', ['timeline'])).toEqual({
      view: 'calendar',
      scale: 'week',
      date: null,
    });
  });

  it('opens the remembered view when the address names none, if the workspace offers it (decision 18)', () => {
    const today: readonly WorkspaceView[] = [...WORKSPACE_VIEWS, 'today'];
    const at = (query: string, narrow: boolean, offered: readonly WorkspaceView[], remembered: WorkspaceView) =>
      readWorkspaceUrl(new URLSearchParams(query), narrow, 'calendar', offered, remembered).view;
    expect(at('', false, WORKSPACE_VIEWS, 'list')).toBe('list');
    expect(at('view=timeline', false, WORKSPACE_VIEWS, 'list')).toBe('timeline');
    expect(at('', true, today, 'timeline')).toBe('timeline');
    expect(at('', false, WORKSPACE_VIEWS, 'today')).toBe('calendar');
  });
});
