import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Node has no constructable stylesheets: a stand-in that keeps the text it was given. */
class FakeSheet {
  text = '';
  replaceSync(text: string): void {
    this.text = text;
  }
}

describe('parseTheme (M5 spec §16.3)', () => {
  it('reads light, dark and auto in any case; anything else is light', async () => {
    const { parseTheme } = await import('../src/theme');
    expect(parseTheme('dark')).toBe('dark');
    expect(parseTheme(' DARK ')).toBe('dark');
    expect(parseTheme('AUTO')).toBe('auto');
    expect(parseTheme('light')).toBe('light');
    for (const value of ['neon', '', null]) expect(parseTheme(value)).toBe('light');
  });
});

describe('themeSheet', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('CSSStyleSheet', FakeSheet);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('parses each theme once per page, when it is first asked for', async () => {
    const { themeSheet } = await import('../src/theme');
    const dark = themeSheet('dark');
    expect(themeSheet('dark')).toBe(dark);
    expect(themeSheet('light')).not.toBe(dark);
    expect(themeSheet('auto')).not.toBe(themeSheet('light'));
  });

  it('gives each theme Bryntum’s file for it: fixed light, fixed dark, or the one that follows the system', async () => {
    const { themeSheet } = await import('../src/theme');
    const text = (theme: 'light' | 'dark' | 'auto') => (themeSheet(theme) as unknown as FakeSheet).text;
    expect(text('light')).toContain('--b-widget-color-scheme');
    expect(text('light')).toMatch(/--b-widget-color-scheme\s*:\s*light/);
    expect(text('dark')).toMatch(/--b-widget-color-scheme\s*:\s*dark/);
    expect(text('auto')).toContain('light-dark(');
    expect(text('auto')).not.toMatch(/--b-widget-color-scheme\s*:/);
  });
});
