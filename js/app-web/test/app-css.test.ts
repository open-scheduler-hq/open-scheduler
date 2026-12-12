/**
 * Rules of the app's style sheet that reviews asked for: the admin tables' headers (review M8) break between
 * syllables, never mid-word anywhere (German "Organ/isatio/nen" at about 900 px), while a cell's long value (an email
 * address, a URL) may still break anywhere; the AI setup's summary keeps its lines (M9 part B review M10).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const CSS = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', 'app.css'), 'utf8');

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

function styleOf(selector: string): CSSStyleDeclaration {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.append(style);
  document.body.innerHTML =
    '<div class="admin-list"><table><thead><tr><th>Organisationen</th></tr></thead>' +
    '<tbody><tr><td>someone@x.example</td></tr></tbody></table></div>' +
    '<p class="describe-it-text">A lab.\nThree microscopes.</p>';
  const element = document.querySelector(selector);
  if (!element) throw new Error(`no ${selector}`);
  return getComputedStyle(element);
}

describe('an admin table', () => {
  it('breaks its headers only between words or syllables', () => {
    const header = styleOf('.admin-list th');
    expect(header.overflowWrap).toBe('normal');
    expect(header.hyphens).toBe('auto');
  });

  it('breaks a long value in a cell anywhere', () => {
    expect(styleOf('.admin-list td').overflowWrap).toBe('anywhere');
  });
});

describe('the AI setup’s summary', () => {
  it('keeps its lines', () => {
    expect(styleOf('.describe-it-text').whiteSpace).toBe('pre-line');
  });
});

describe('a person picker', () => {
  it('opens its list below the whole field, so the label, what is typed and the hint stay in sight', () => {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    document.body.innerHTML = '<div class="field person-picker"><input><div class="person-picker-list"></div></div>';
    const list = getComputedStyle(document.querySelector('.person-picker-list') as Element);
    expect([list.position, list.top]).toEqual(['absolute', '100%']);
  });
});

describe('"Describe a booking"', () => {
  it('lays its field and "Go" out on one line, and keeps an empty status line shown, as a live region must be', () => {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    document.body.innerHTML =
      '<div class="book-it"><form class="book-it-form"><label>Describe</label><input></form>' +
      '<p class="book-it-status" role="status"></p></div>';
    expect(getComputedStyle(document.querySelector('.book-it-form') as Element).display).toBe('flex');
    const status = getComputedStyle(document.querySelector('.book-it-status') as Element);
    expect(status.display).not.toBe('none');
    expect(status.marginTop).toBe('0px');
  });
});
