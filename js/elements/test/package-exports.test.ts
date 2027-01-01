/**
 * The package's entries: `@open-scheduler/elements` never loads Bryntum Calendar, an
 * optional peer dependency; `@open-scheduler/elements/calendar` is its own entry, built and typed. Read from the
 * sources and the build's configuration, so it holds before a build.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import config from '../vite.config';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const IMPORT = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(?\s*['"]([^'"]+)['"]/g;

/** Every module `entry` loads, by its relative imports, and the packages they name. */
function graph(entry: string): { modules: Set<string>; packages: Set<string> } {
  const modules = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (modules.has(file)) return;
    modules.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(IMPORT)) {
      const specifier = match[1] ?? match[2] ?? '';
      if (!specifier.startsWith('.')) {
        packages.add(specifier);
        continue;
      }
      const base = resolve(dirname(file), specifier.replace(/\?.*$/, ''));
      const found = [base, `${base}.ts`, resolve(base, 'index.ts')].find(
        (candidate) => candidate.endsWith('.ts') && existsSync(candidate),
      );
      if (found) visit(found);
    }
  };
  visit(resolve(root, entry));
  return { modules, packages };
}

describe('the package’s entries', () => {
  it('index loads no part of the calendar, nor Bryntum Calendar', () => {
    const { modules, packages } = graph('src/index.ts');
    expect([...modules].filter((file) => file.includes('/src/calendar/'))).toEqual([]);
    expect([...packages].filter((name) => name.startsWith('@bryntum/calendar-community'))).toEqual([]);
  });

  it('the calendar entry loads Bryntum Calendar and everything index has', () => {
    const { packages } = graph('src/calendar/index.ts');
    expect([...packages].some((name) => name.startsWith('@bryntum/calendar-community'))).toBe(true);
    expect(graph('src/calendar/index.ts').modules.has(resolve(root, 'src/index.ts'))).toBe(true);
  });

  it('exports ./calendar from the build, which has it as an entry', () => {
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    expect(manifest.exports['./calendar']).toEqual({
      types: './dist/calendar/index.d.ts',
      import: './dist/calendar/index.js',
    });
    const build = (typeof config === 'function' ? config({ mode: 'production', command: 'build' }) : config) as {
      build: { lib: { entry: Record<string, string> } };
    };
    expect(build.build.lib.entry).toEqual({
      index: 'src/index.ts',
      'calendar/index': 'src/calendar/index.ts',
      'gantt/index': 'src/gantt/index.ts',
      plugins: 'src/plugins.ts',
      fields: 'src/fields.ts',
    });
    expect(manifest.peerDependenciesMeta['@bryntum/calendar-community']).toEqual({ optional: true });
  });

  it('the gantt entry is its own: no other loads it, nor Bryntum Gantt, and it defines no other element', () => {
    for (const entry of ['index', 'calendar/index', 'plugins', 'fields', 'standalone']) {
      const { modules, packages } = graph(`src/${entry}.ts`);
      expect([...modules].filter((file) => file.includes('/src/gantt/'))).toEqual([]);
      expect([...packages].filter((name) => name.startsWith('@bryntum/gantt-community'))).toEqual([]);
    }
    const { modules, packages } = graph('src/gantt/index.ts');
    expect([...packages].some((name) => name.startsWith('@bryntum/gantt-community'))).toBe(true);
    expect([...modules].filter((file) => /\/src\/(os-|calendar\/|index\.ts)/.test(file))).toEqual([]);
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    expect(manifest.exports['./gantt']).toEqual({
      types: './dist/gantt/index.d.ts',
      import: './dist/gantt/index.js',
    });
    expect(manifest.peerDependenciesMeta['@bryntum/gantt-community']).toEqual({ optional: true });
  });

  it('the plugins entry gives the built-in UI plugins without Bryntum, an element or the default registry', async () => {
    const { modules, packages } = graph('src/plugins.ts');
    expect([...packages].filter((name) => name.startsWith('@bryntum/'))).toEqual([]);
    expect([...modules].filter((file) => /\/src\/(os-|form\/|calendar\/|index\.ts)/.test(file))).toEqual([]);
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    expect(manifest.exports['./plugins']).toEqual({ types: './dist/plugins.d.ts', import: './dist/plugins.js' });
    const entry = await import('../src/plugins');
    expect(Object.keys(entry).sort()).toEqual(['attachmentName', 'csvQuery', 'csvUi', 'icsUi', 'saveDownload']);
    // The same modules as the index's, so a bundle that has both has one of each plugin.
    expect(graph('src/index.ts').modules.has(resolve(root, 'src/builtin/ics-ui.ts'))).toBe(true);
    expect(modules.has(resolve(root, 'src/builtin/ics-ui.ts'))).toBe(true);
    expect(modules.has(resolve(root, 'src/builtin/csv-ui.ts'))).toBe(true);
  });

  it('the fields entry gives the booking form’s field editors without Bryntum or an element', async () => {
    // A host's own forms (an admin screen editing a resource's custom fields, M7 part H1) use the same editors.
    const { modules, packages } = graph('src/fields.ts');
    expect([...packages].filter((name) => name.startsWith('@bryntum/'))).toEqual([]);
    expect([...modules].filter((file) => /\/src\/(os-|calendar\/|index\.ts)/.test(file))).toEqual([]);
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    expect(manifest.exports['./fields']).toEqual({ types: './dist/fields.d.ts', import: './dist/fields.js' });
    const entry = await import('../src/fields');
    expect(Object.keys(entry).sort()).toEqual(['CORE_FIELD_TYPES', 'buildField']);
    expect(entry.CORE_FIELD_TYPES).toEqual([
      'text',
      'number',
      'boolean',
      'date',
      'select',
      'principals',
      'image',
      'resource',
    ]);
    // The form's own module, so a bundle with both has one of each editor.
    expect(modules.has(resolve(root, 'src/form/fields.ts'))).toBe(true);
  });

  it('builds the standalone file from both entries', () => {
    const build = (typeof config === 'function' ? config({ mode: 'standalone', command: 'build' }) : config) as {
      build: { lib: { entry: string | Record<string, string> } };
    };
    expect(build.build.lib.entry).toEqual({ 'standalone/os-elements': 'src/standalone.ts' });
    const source = readFileSync(resolve(root, 'src/standalone.ts'), 'utf8');
    expect(source).toMatch(/from '\.\/calendar\/index'/);
  });
});
