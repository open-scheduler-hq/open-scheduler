/** Where the names of marked periods stand (M12 spec §4.4): in lanes under the dates, none on another. */
import { describe, expect, it } from 'vitest';
import { lanes } from '../src/gantt/overlay';

const at = (left: number, right: number, name = 'Trade fair') => ({ left, right, name });

describe('the names of marked periods', () => {
  it('stand side by side where there is room', () => {
    expect(lanes([at(0, 200), at(200, 400), at(500, 510)])).toEqual([
      { lane: 0, room: 200 },
      { lane: 0, room: 300 },
      { lane: 0, room: Number.POSITIVE_INFINITY },
    ]);
  });

  it('go above one another where their periods overlap, or a name is longer than its period', () => {
    expect(lanes([at(0, 300), at(100, 200), at(310, 400)]).map(({ lane }) => lane)).toEqual([0, 1, 0]);
    expect(lanes([at(0, 10), at(20, 30), at(200, 210)]).map(({ lane }) => lane)).toEqual([0, 1, 0]);
  });

  it('have three lanes at most: then the one that would be free first is cut off', () => {
    const crowded = lanes([at(0, 10), at(20, 30), at(40, 50), at(60, 70)]);
    expect(crowded.map(({ lane }) => lane)).toEqual([0, 1, 2, 0]);
    expect(crowded.map(({ room }) => room)).toEqual([60, ...Array(3).fill(Number.POSITIVE_INFINITY)]);
  });
});
