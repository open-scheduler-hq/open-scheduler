// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';

describe('the built-in UI plugins', () => {
  it('are on the default registry, each shown only when the server has its plugin', async () => {
    const elements = await import('../src/index');
    const ids = (active: string[]) =>
      elements.defaultRegistry.list('toolbarActions', new Set(active)).map((action) => action.id);
    expect(ids([])).toEqual([]);
    expect(ids(['csv'])).toEqual(['csv.export']);
    expect(ids(['csv', 'ics'])).toEqual(['csv.export', 'ics.subscribe']);
    expect([elements.csvUi.name, elements.icsUi.name]).toEqual(['csv-ui', 'ics-ui']);
  });
});
