/**
 * The style sheets' order (M11): what is left of the old styles is in a cascade layer, so MUI's rules, which are in
 * none, win over them whatever their selectors; the plugins' and the theme's files are in no layer.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appCss, appImports } from './css';

const STYLES = join(import.meta.dirname, '..', 'src', 'styles');
const THEME = join(import.meta.dirname, '..', 'src', 'theme');
const OLD = join(STYLES, 'old');

describe('index.css', () => {
  const index = readFileSync(join(STYLES, 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  it('holds the layers’ order and the imports, nothing else', () => {
    const lines = index
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    expect(lines[0]).toBe('@layer old;');
    for (const line of lines.slice(1)) expect(line).toMatch(/^@import "[^"]+"( layer\(old\))?;$/);
  });

  it('imports every file of styles/old, each into the layer', () => {
    const files = readdirSync(OLD).map((name) => join(OLD, name));
    const imports = appImports().filter(({ path }) => path.startsWith(OLD));
    expect(imports.map(({ path }) => path).sort()).toEqual(files.sort());
    for (const { path, layer } of imports) expect(layer, path).toBe('old');
  });

  it('imports the plugins’ and the theme’s files into none', () => {
    const others = appImports().filter(({ path }) => !path.startsWith(OLD));
    expect(others.map(({ path }) => path)).toEqual([
      join(STYLES, 'plugins.css'),
      join(THEME, 'page.css'),
      join(THEME, 'elements.css'),
    ]);
    for (const { path, layer } of others) expect(layer, path).toBeNull();
  });
});

describe('the old styles', () => {
  it('say nothing is important: in a layer that would win over every rule outside it', () => {
    for (const name of readdirSync(OLD)) {
      expect(readFileSync(join(OLD, name), 'utf8'), name).not.toMatch(/!\s*important/);
    }
  });
});

describe('the app’s properties', () => {
  it('are defined where a rule uses them without a fallback', () => {
    const css = appCss().replace(/\/\*[\s\S]*?\*\//g, '');
    const defined = new Set([...css.matchAll(/(--os-[\w-]+)\s*:/g)].map((match) => match[1]));
    const used = new Set([...css.matchAll(/var\((--os-[\w-]+)\)/g)].map((match) => match[1]));
    expect([...used].filter((name) => !defined.has(name))).toEqual([]);
  });
});
