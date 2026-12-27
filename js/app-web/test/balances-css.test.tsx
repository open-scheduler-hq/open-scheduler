/**
 * The app's balances: its layout must not show an `<os-balances>` that
 * hid itself (nothing the reader may see), and the dialog keeps its single column then.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BookingDialogBody } from '../src/pages/new-booking';
import { OwnBalances } from '../src/pages/workspace';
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
    const looks = (hidden: boolean) => {
      const { unmount } = renderPart(
        <OwnBalances>
          <div data-testid="balances" className="own-balances" hidden={hidden} />
        </OwnBalances>,
      );
      const { display, marginBottom } = getComputedStyle(screen.getByTestId('balances'));
      unmount();
      return [display, marginBottom];
    };
    expect(looks(true)[0]).toBe('none');
    expect(looks(false)).toEqual(['block', '12px']); // clear of the view under it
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
