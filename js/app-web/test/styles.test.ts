/** The style sheets (M11): MUI draws the controls; these say what it doesn't reach, none of it louder than MUI. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appCss, appImports } from './css';

const STYLES = join(import.meta.dirname, '..', 'src', 'styles');
const THEME = join(import.meta.dirname, '..', 'src', 'theme');

/** Without their comments. */
const plain = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('index.css', () => {
  it('holds imports, nothing else, and none into a cascade layer', () => {
    const lines = plain(readFileSync(join(STYLES, 'index.css'), 'utf8')).split('\n');
    for (const line of lines.filter((text) => text.trim())) expect(line).toMatch(/^@import "[^"]+";$/);
  });

  it('imports the plugins’ and the theme’s files', () => {
    expect(appImports()).toEqual([join(STYLES, 'plugins.css'), join(THEME, 'page.css'), join(THEME, 'elements.css')]);
  });
});

describe('the rules for what MUI doesn’t draw', () => {
  it('leave its own parts alone: a selector of one tag or of nothing, or one that names a plugin’s place', () => {
    const page = plain(readFileSync(join(THEME, 'page.css'), 'utf8'));
    expect(page).toMatch(/(^|\n):where\(:focus-visible\) \{/);
    expect(page).not.toMatch(/(^|\n):focus-visible/);
    const plugins = plain(readFileSync(join(STYLES, 'plugins.css'), 'utf8'));
    const selectors = [...plugins.matchAll(/(?:^|[}{;])\s*([^{}@;]+)\{/g)].flatMap(([, list = '']) =>
      list.split(/,\n/),
    );
    expect(selectors.length).toBeGreaterThan(10);
    for (const selector of selectors)
      expect(selector.trim()).toMatch(/^(\.settings-panel|:where\(\.field-editor\)|\.os-)/);
  });
});

describe('the app’s properties', () => {
  it('are defined where a rule uses them without a fallback', () => {
    const css = plain(appCss());
    const defined = new Set([...css.matchAll(/(--os-[\w-]+)\s*:/g)].map((match) => match[1]));
    const used = new Set([...css.matchAll(/var\((--os-[\w-]+)\)/g)].map((match) => match[1]));
    expect([...used].filter((name) => !defined.has(name))).toEqual([]);
  });
});
