/**
 * Rules the app's style sheet keeps: the admin tables' headers break between
 * syllables, never mid-word anywhere (German "Organ/isatio/nen" at about 900 px), while a cell's long value (an email
 * address, a URL) may still break anywhere; the AI setup's summary keeps its lines.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AdminList } from '../src/admin/list';
import { addSheet, removeSheets } from './css';
import { renderPart } from './part';

afterEach(() => {
  cleanup(); // before the page is emptied: an open dialog takes itself out of it
  removeSheets();
  document.body.innerHTML = '';
});

function styleOf(selector: string): CSSStyleDeclaration {
  addSheet();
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

describe('a list on the shared table', () => {
  it('breaks its headers between words or syllables, and a long value anywhere, as the older tables do', () => {
    addSheet();
    renderPart(
      <AdminList
        caption="Members"
        empty="None."
        columns={[{ key: 'email', label: 'Organisationen', cell: (email: string) => email }]}
        rows={['someone@x.example']}
        rowKey={(email) => email}
      />,
    );
    const header = getComputedStyle(screen.getByRole('columnheader', { name: 'Organisationen' }));
    expect([header.overflowWrap, header.hyphens]).toEqual(['normal', 'auto']);
    const cell = screen.getByText('someone@x.example').closest('td, th') as Element;
    expect(getComputedStyle(cell).overflowWrap).toBe('anywhere');
  });
});

describe('the AI setup’s summary', () => {
  it('keeps its lines', () => {
    expect(styleOf('.describe-it-text').whiteSpace).toBe('pre-line');
  });
});

describe('a link that looks like a button', () => {
  it('has its text in the middle, as a button has by itself: for a finger it is taller than its text', () => {
    addSheet();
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
    addSheet();
    document.body.innerHTML = '<a class="button" href="/people/new">Add a person</a>';
    expect(getComputedStyle(document.querySelector('a') as Element).textDecoration).toBe('none');
  });
});

describe('rules of two files that meet on one element', () => {
  const looksOf = (html: string, selector: string): CSSStyleDeclaration => {
    // The theme's colours come from MUI at run time: happy-dom drops a border whose colour it can't resolve.
    addSheet().append(':root { --mui-palette-error-main: #c32f3e; --mui-palette-divider: #e5e7ec; }');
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
});
