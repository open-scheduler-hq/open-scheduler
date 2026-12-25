/**
 * The app's balances: its layout must not show an `<os-balances>` that
 * hid itself (nothing the reader may see), and the dialog keeps its single column then.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BookingDialogBody } from '../src/pages/workspace';
import { addSheet, removeSheets } from './css';
import { renderPart } from './part';

afterEach(() => {
  cleanup(); // before the page is emptied: an open dialog takes itself out of it
  removeSheets();
  document.body.innerHTML = '';
});

describe('a hidden <os-balances>', () => {
  it('stays hidden on the workspace page', () => {
    addSheet();
    const shown = (html: string) => {
      document.body.innerHTML = html;
      return getComputedStyle(document.querySelector('os-balances') as Element).display;
    };
    expect(shown('<os-balances class="workspace-balances" hidden></os-balances>')).toBe('none');
    expect(shown('<os-balances class="workspace-balances"></os-balances>')).toBe('block');
  });

  it('stays hidden beside the form, and shows when it has something to say', () => {
    addSheet();
    const body = (hidden: boolean) => (
      <BookingDialogBody>
        <p>form</p>
        <div data-testid="balances" className="booking-balances" hidden={hidden} />
      </BookingDialogBody>
    );
    const { unmount } = renderPart(body(true));
    expect(getComputedStyle(screen.getByTestId('balances')).display).toBe('none');
    unmount();
    renderPart(body(false));
    expect(getComputedStyle(screen.getByTestId('balances')).display).toBe('block');
  });
});
