/**
 * Light, dark or the system's (M11 spec §3): `public/scheme.js` sets it before the page is drawn, `useMode` reads and
 * changes it, and both read the same place in the browser's storage.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MODE_KEY, useMode } from '../src/theme/mode';
import { apiFor, renderTree, sessionOut } from './render';
import { endSystem, lightSystem, refuseStorage, shown, systemTurns } from './scheme';

beforeEach(() => lightSystem());
afterEach(endSystem);

describe('scheme.js', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'public', 'scheme.js'), 'utf8');
  // As the browser runs a classic script: in the page's own scope.
  const run = () => new Function(source)();

  it.each([
    ['light', false, 'light'],
    ['light', true, 'light'],
    ['dark', false, 'dark'],
    ['dark', true, 'dark'],
    ['system', false, 'light'],
    ['system', true, 'dark'],
    [null, false, 'light'],
    [null, true, 'dark'],
    ['purple', false, 'light'],
    ['purple', true, 'dark'],
  ])('with %s chosen and the system dark: %s, shows %s', (chosen, system, scheme) => {
    if (system) systemTurns('dark');
    if (chosen) window.localStorage.setItem(MODE_KEY, chosen);
    run();
    expect(shown()).toBe(scheme);
  });

  it('shows the system’s where the browser refuses its storage', () => {
    systemTurns('dark');
    refuseStorage();
    run();
    expect(shown()).toBe('dark');
  });

  it('is small, and names nothing of a version: the browser keeps it for an hour, after an upgrade too', () => {
    expect(source.length).toBeLessThan(1000);
    expect(source).not.toMatch(/import|assets|\/api\//);
  });
});

function Choices() {
  const { mode, setMode } = useMode();
  return (
    <>
      <output>{mode}</output>
      {(['light', 'dark', 'system'] as const).map((each) => (
        <button key={each} type="button" onClick={() => setMode(each)}>
          {each}
        </button>
      ))}
    </>
  );
}

describe('useMode', () => {
  const open = async () => {
    renderTree('/', apiFor(sessionOut()), <Choices />);
    return screen.findByRole('status');
  };
  const choose = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  it('starts with the system’s, and follows it', async () => {
    const mode = await open();
    expect([mode.textContent, shown()]).toEqual(['system', 'light']);
    systemTurns('dark');
    expect([mode.textContent, shown()]).toEqual(['system', 'dark']);
  });

  it('keeps what is chosen, whatever the system does', async () => {
    const mode = await open();
    choose('dark');
    expect([mode.textContent, shown()]).toEqual(['dark', 'dark']);
    expect(window.localStorage.getItem(MODE_KEY)).toBe('dark');
    systemTurns('dark');
    systemTurns('light');
    expect(shown()).toBe('dark');
    choose('system');
    expect([mode.textContent, shown()]).toEqual(['system', 'light']);
  });

  it('starts with what was chosen before, from its first render', async () => {
    window.localStorage.setItem(MODE_KEY, 'dark');
    const mode = await open();
    expect([mode.textContent, shown()]).toEqual(['dark', 'dark']);
  });

  it('reads anything it doesn’t know as the system’s', async () => {
    window.localStorage.setItem(MODE_KEY, 'purple');
    const mode = await open();
    expect([mode.textContent, shown()]).toEqual(['system', 'light']);
    systemTurns('dark');
    expect([mode.textContent, shown()]).toEqual(['system', 'dark']);
    systemTurns('light');
    expect(shown()).toBe('light');
    choose('dark');
    expect(shown()).toBe('dark');
  });

  it('follows a choice made in another tab', async () => {
    const mode = await open();
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: MODE_KEY, newValue: 'dark' }));
    });
    expect([mode.textContent, shown()]).toEqual(['dark', 'dark']);
  });

  it('reads what it doesn’t know from another tab as the system’s, and leaves that tab’s choice in the storage', async () => {
    window.localStorage.setItem(MODE_KEY, 'dark');
    const mode = await open();
    // A newer version of the app in the other tab, say.
    window.localStorage.setItem(MODE_KEY, 'purple');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: MODE_KEY, newValue: 'purple' }));
    });
    expect([mode.textContent, shown()]).toEqual(['system', 'light']);
    expect(window.localStorage.getItem(MODE_KEY)).toBe('purple');
  });

  it('starts with the system’s again once the storage is emptied in another tab', async () => {
    window.localStorage.setItem(MODE_KEY, 'dark');
    const mode = await open();
    window.localStorage.clear();
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: MODE_KEY, newValue: null }));
    });
    expect([mode.textContent, shown()]).toEqual(['system', 'light']);
  });

  it('changes for this visit where the browser refuses its storage', async () => {
    refuseStorage();
    const mode = await open();
    choose('dark');
    expect([mode.textContent, shown()]).toEqual(['dark', 'dark']);
  });
});
