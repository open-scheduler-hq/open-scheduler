import { describe, expect, it } from 'vitest';
import { codeIn } from '../src/visitors/codes';
import { lengthText, minutesOf, tidyLength } from '../src/visitors/lengths';

describe('the rules’ lengths', () => {
  it.each([
    ['PT240M', 240, 'PT4H', '4 hours'],
    ['PT1500M', 1500, 'P1DT1H', '1 day, 1 hour'],
    ['P2W', 20_160, 'P14D', '14 days'],
    ['P6M', null, 'P6M', '6 months'],
    ['rubbish', null, 'rubbish', 'rubbish'],
  ])('%s', (iso, minutes, tidy, text) => {
    expect([minutesOf(iso), tidyLength(iso), lengthText(iso, 'en')]).toEqual([minutes, tidy, text]);
  });

  it('says them in German', () => {
    expect(lengthText('PT90M', 'de')).toBe('1 Stunde, 30 Minuten');
  });
});

describe('the code in an address', () => {
  it.each([
    ['#link=abc', 'abc'],
    ['#visit=abc', null],
    ['#code=abc', null],
    ['#link=', null],
    ['', null],
  ])('%s', (hash, code) => {
    expect(codeIn(hash, 'link')).toBe(code);
  });
});
