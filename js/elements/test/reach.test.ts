import { describe, expect, it } from 'vitest';
import { nearer, pixels } from '../src/reach';

const span = (start: number, end: number) => ({ start, end });

describe('nearer', () => {
  it('gives a bar half of the free ground on each side, up to the next bar', () => {
    const row = nearer([span(2, 4), span(10, 11), span(0, 1), span(21, 30), span(15, 16)]);
    expect(row(span(10, 11))).toEqual({ before: 3, after: 2 });
    expect(row(span(0, 1))).toEqual({ before: Number.POSITIVE_INFINITY, after: 0.5 });
  });

  it('gives none beside a bar that touches it, so each keeps its own ground', () => {
    expect(nearer([span(9, 10), span(10, 11), span(11, 12)])(span(10, 11))).toEqual({ before: 0, after: 0 });
  });

  it('leaves out the bars that overlap it, which lie on other lines, and itself', () => {
    const bar = span(10, 11);
    expect(nearer([bar, span(8, 12), span(10, 11), span(14, 15)])(bar)).toEqual({
      before: Number.POSITIVE_INFINITY,
      after: 1.5,
    });
  });

  it('finds what a look at every other bar finds, in a row with bars of any length', () => {
    let seed = 7;
    const next = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    const row = Array.from({ length: 300 }, () => {
      const start = next(2000);
      return span(start, start + 1 + next(next(8) === 0 ? 400 : 6));
    });
    const beside = nearer(row);
    for (const bar of row) {
      const [ends, starts] = [row.map((other) => other.end), row.map((other) => other.start)];
      expect(beside(bar)).toEqual({
        before: (bar.start - Math.max(...ends.filter((end) => end <= bar.start))) / 2,
        after: (Math.min(...starts.filter((start) => start >= bar.end)) - bar.end) / 2,
      });
    }
  });

  it('reads the row’s bars once, however many of them ask: a year’s row can hold a thousand', () => {
    let read = 0;
    const beside = nearer(
      (function* () {
        for (let at = 0; at < 1000; at++) {
          read += 1;
          yield span(at * 10, at * 10 + 1);
        }
      })(),
    );
    for (let at = 0; at < 1000; at++) beside(span(at * 10, at * 10 + 1));
    expect(read).toBe(1000);
  });

  it('leaves out a bar without a time', () => {
    expect(nearer([span(Number.NaN, Number.NaN), span(10, 11), span(12, 13)])(span(10, 11)).after).toBe(0.5);
  });
});

describe('pixels', () => {
  it('reads a length in pixels, and nothing else', () => {
    expect([' 24px', '0.5px', '.5px'].map(pixels)).toEqual([24, 0.5, 0.5]);
    expect(['', '2em', '24', 'calc(24px)', '-4px', 'none'].map(pixels)).toEqual([0, 0, 0, 0, 0, 0]);
  });
});
