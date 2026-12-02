// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toasts } from '../src/toast';

describe('Toasts', () => {
  let root: ShadowRoot;
  let toasts: Toasts;

  beforeEach(() => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    document.body.append(host);
    root = host.attachShadow({ mode: 'open' });
    toasts = new Toasts(root);
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('shows text as text, never as HTML', () => {
    const toast = toasts.show('<img src=x onerror=alert(1)> is booked', { kind: 'error', closeLabel: 'Close' });
    expect(toast.querySelector('img')).toBeNull();
    expect(toast.querySelector('.os-toast-text')?.textContent).toBe('<img src=x onerror=alert(1)> is booked');
    expect(root.querySelector('.os-toasts')?.contains(toast)).toBe(true);
  });

  it('announces errors as alerts and the rest politely', () => {
    expect(toasts.show('No', { kind: 'error', closeLabel: 'Close' }).getAttribute('role')).toBe('alert');
    expect(toasts.show('Hm', { kind: 'warning', closeLabel: 'Close' }).getAttribute('role')).toBe('status');
    expect(root.querySelector('.os-toasts')?.getAttribute('aria-live')).toBe('polite');
  });

  it('closes on its button and on its own after a while', () => {
    const first = toasts.show('One', { kind: 'warning', closeLabel: 'Schließen' });
    const button = first.querySelector('button');
    expect(button?.getAttribute('aria-label')).toBe('Schließen');
    button?.click();
    expect(first.isConnected).toBe(false);

    const second = toasts.show('Two', { kind: 'warning', closeLabel: 'Close', timeout: 1000 });
    vi.advanceTimersByTime(999);
    expect(second.isConnected).toBe(true);
    vi.advanceTimersByTime(1);
    expect(second.isConnected).toBe(false);
  });

  it('clears all toasts, e.g. before a reload', () => {
    toasts.show('One', { kind: 'warning', closeLabel: 'Close' });
    toasts.show('Two', { kind: 'error', closeLabel: 'Close' });
    toasts.clear();
    expect(root.querySelectorAll('.os-toast')).toHaveLength(0);
  });
});
