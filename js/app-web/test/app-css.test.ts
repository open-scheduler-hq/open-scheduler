/**
 * Rules the app's style sheet keeps: the admin tables' headers break between
 * syllables, never mid-word anywhere (German "Organ/isatio/nen" at about 900 px), while a cell's long value (an email
 * address, a URL) may still break anywhere; the AI setup's summary keeps its lines.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { appCss } from './css';

const CSS = appCss();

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

describe('a link that looks like a button', () => {
  it('has its text in the middle, as a button has by itself: for a finger it is taller than its text', () => {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    document.body.innerHTML =
      '<a class="button primary" href="/people/new">Add a person</a>' +
      '<div class="providers"><a class="button provider" href="/oidc">Sign in with Test ID</a></div>';
    for (const [link, display] of [
      ['.primary', 'inline-flex'],
      ['.provider', 'flex'],
    ] as const) {
      const looks = getComputedStyle(document.querySelector(link) as Element);
      expect([looks.display, looks.alignItems, looks.justifyContent], link).toEqual([display, 'center', 'center']);
    }
  });

  it('has no line under its text, as a link in a sentence has', () => {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    document.body.innerHTML = '<a class="button" href="/people/new">Add a person</a>';
    expect(getComputedStyle(document.querySelector('a') as Element).textDecoration).toBe('none');
  });
});

describe('rules of two files that meet on one element', () => {
  const looksOf = (html: string, selector: string): CSSStyleDeclaration => {
    const style = document.createElement('style');
    // The theme's colours come from MUI at run time: happy-dom drops a border whose colour it can't resolve.
    style.textContent = `:root { --mui-palette-error-main: #c32f3e; --mui-palette-divider: #e5e7ec; }\n${CSS}`;
    document.head.append(style);
    document.body.innerHTML = html;
    return getComputedStyle(document.querySelector(selector) as Element);
  };

  it('mark a booking type’s rule that was refused with the danger’s edge, not the frame of the others', () => {
    const looks = looksOf(
      '<div class="rules"><fieldset class="field field-group rule" aria-invalid="true"></fieldset></div>',
      'fieldset',
    );
    expect([looks.borderLeftWidth, looks.paddingLeft]).toEqual(['3px', '8px']);
  });

  it('keep a dialog’s title without a gap under it, also for a dialog opened from a card', () => {
    const title = looksOf(
      '<div class="card"><dialog open><div class="dialog-header"><h2>Off</h2></div></dialog></div>',
      'h2',
    );
    expect(title.marginBottom).toBe('0px');
  });
});
