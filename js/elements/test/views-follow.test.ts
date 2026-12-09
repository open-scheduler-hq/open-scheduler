/** Following a workspace's `views` (M8 part D decision 21; final review I2 and I9): what wins, and from which day. */
import { describe, expect, it } from 'vitest';
import { followViews, type ViewsState } from '../src/views-follow';

const DATE = new Date('2026-12-09T12:00:00Z'); // the page's day: its `date` attribute, or today
const SHOWN = new Date('2026-12-01T12:00:00Z'); // the period the element shows: the month's first day at first

function state(overrides: Partial<ViewsState> = {}): ViewsState {
  return {
    picked: { view: false, groupBy: false, utilization: false },
    view: 'month',
    groupBy: 'tree',
    followed: undefined,
    date: DATE,
    anchor: SHOWN,
    ...overrides,
  };
}

describe('followViews', () => {
  it('opens the first read’s range at the page’s day, not the month’s first (I2)', () => {
    const followed = followViews({ range: 'week', group_by: ' department ', utilization: 'left' }, state());
    expect(followed).toMatchObject({
      range: { view: 'week', anchor: DATE },
      groupBy: 'department',
      utilization: 'left',
      utilizationOn: 'left',
    });
  });

  it('leaves what the page or the user picked: an attribute or the toolbar wins', () => {
    const picked = { view: true, groupBy: true, utilization: true };
    const followed = followViews({ range: 'week', group_by: 'department', utilization: 'off' }, state({ picked }));
    expect(followed).toEqual({ key: expect.any(String) });
  });

  it('does nothing for views it followed already, and on a later change starts from the period shown', () => {
    const first = followViews({ range: 'week' }, state());
    expect(followViews({ range: 'week' }, state({ view: 'week', followed: first?.key }))).toBeNull();
    const later = followViews({ range: 'day' }, state({ view: 'week', followed: first?.key }));
    expect(later?.range).toEqual({ view: 'day', anchor: SHOWN });
  });

  it('keeps the view it shows, ignores a range it doesn’t know and a blank grouping, and turns the strip off', () => {
    expect(followViews({ range: 'month', group_by: '  ' }, state())).toEqual({
      key: expect.any(String),
      utilization: 'off',
    });
    expect(followViews({ range: 'decade' as never }, state())?.range).toBeUndefined();
  });

  it('passes a grouping by a field that no longer exists on, for the element to warn about and show the tree', () => {
    expect(followViews({ group_by: 'gone' }, state())?.groupBy).toBe('gone');
  });
});
