/**
 * The app's balances (M8 plan decision 30; final review, finding 11): its layout must not show an `<os-balances>` that
 * hid itself (nothing the reader may see), and the dialog keeps its single column then.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const CSS = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', 'app.css'), 'utf8');

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

function shown(html: string, selector: string): string {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.append(style);
  document.body.innerHTML = html;
  const element = document.querySelector(selector);
  if (!element) throw new Error(`no ${selector}`);
  return getComputedStyle(element).display;
}

describe('a hidden <os-balances>', () => {
  it('stays hidden on the workspace page', () => {
    expect(shown('<os-balances class="workspace-balances" hidden></os-balances>', 'os-balances')).toBe('none');
    expect(shown('<os-balances class="workspace-balances"></os-balances>', 'os-balances')).toBe('block');
  });

  it('stays hidden beside the form', () => {
    const dialog =
      '<dialog class="booking-dialog with-balances"><div class="booking-dialog-body"><os-booking-form></os-booking-form>' +
      '<os-balances class="booking-balances" hidden></os-balances></div></dialog>';
    expect(shown(dialog, 'os-balances')).toBe('none');
  });
});
