/**
 * Each product's screens are a folder of their own (`src/products/<product>`), so one can change, or go, without
 * the others: what several products use is outside them (`products/parts`, `reads`, `ui`).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const PRODUCTS = join(import.meta.dirname, '..', 'src', 'products');
/** The folders beside the products' own. */
const SHARED = ['parts'];

const folders = readdirSync(PRODUCTS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const products = folders.filter((name) => !SHARED.includes(name));

/** The folder of `products` that `path` lies in; null outside them all. */
function productOf(path: string): string | null {
  const [folder = '', ...rest] = relative(PRODUCTS, path).split(sep);
  return rest.length > 0 && products.includes(folder) ? folder : null;
}

/** What the files of `folder` import from a product's folder other than their own: `file: import`. */
function foreignImports(folder: string): string[] {
  const root = join(PRODUCTS, folder);
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/.test(name))
    .flatMap((name) => {
      const file = join(root, name);
      const imports = [...readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)];
      return imports
        .map(([, target = '']) => target)
        .filter((target) => {
          const product = productOf(resolve(dirname(file), target));
          return product !== null && product !== folder;
        })
        .map((target) => `${folder}/${name}: ${target}`);
    });
}

describe("the products' folders", () => {
  it('are the products', () => {
    expect(products.sort()).toEqual(['equipment', 'gantt', 'leave', 'planning']);
  });

  it.each(folders)('%s imports nothing from another product', (folder) => {
    expect(foreignImports(folder)).toEqual([]);
  });
});
