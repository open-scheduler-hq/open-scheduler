/**
 * The app's balances: its layout must not show an `<os-balances>` that
 * hid itself (nothing the reader may see), and the dialog keeps its single column then.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { appCss } from './css';

const CSS = appCss();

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
      '<div role="dialog" class="booking-dialog with-balances"><div class="booking-dialog-body"><os-booking-form></os-booking-form>' +
      '<os-balances class="booking-balances" hidden></os-balances></div></div>';
    expect(shown(dialog, 'os-balances')).toBe('none');
  });
});
