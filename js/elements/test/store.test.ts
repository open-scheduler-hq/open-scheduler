import type { AssignmentRow, EventRow } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { storeEvent } from '../src/store';

const WORDS: Record<string, string> = { 'ui.busy': 'Belegt', 'ui.private': 'Privat' };
const words = (code: string) => WORDS[code] ?? code;
const START = new Date(2026, 11, 14, 9);
const END = new Date(2026, 11, 14, 10);

function event(fields: Partial<EventRow> = {}): EventRow {
  return { id: 'e1', name: 'Calibration', startDate: START, endDate: END, busy: false, ...fields };
}

function assignment(resourceId: string, amount: number | null): AssignmentRow {
  return { id: `e1:${resourceId}`, eventId: 'e1', resourceId, amount };
}

describe('storeEvent', () => {
  it('gives a booking on one resource its amount, for the editor, and none on several or without one', () => {
    expect(storeEvent(event(), [assignment('r1', 2)], words)).toEqual({ ...event(), amount: 2 });
    expect(storeEvent(event(), [assignment('r1', null)], words)).toMatchObject({ amount: null });
    expect(storeEvent(event(), [assignment('r1', 2), assignment('r2', 2)], words)).toMatchObject({ amount: null });
    expect(storeEvent(event(), [], words)).toMatchObject({ amount: null });
  });

  it("names busy and private blocks in the element's language, and keeps a private block's label", () => {
    expect(storeEvent(event({ busy: true, name: 'Busy' }), [], words)).toMatchObject({ name: 'Belegt' });
    expect(storeEvent(event({ kind: 'private', label: '' }), [], words)).toMatchObject({ name: 'Privat' });
    expect(storeEvent(event({ kind: 'private', label: 'Away' }), [], words)).toMatchObject({ name: 'Away' });
  });

  it("keeps another workspace's booking as it is", () => {
    const other = event({ kind: 'other', workspaceName: 'Team' });
    expect(storeEvent(other, [assignment('r1', 2)], words)).toEqual(other);
  });
});
