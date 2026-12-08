// @vitest-environment happy-dom
/**
 * The download helpers on `@open-scheduler/elements/plugins` (M7 part H1 plan, decision 11): a host saving a file the
 * API sends (a CSV export, a workspace's template) names it as the server does and gets German CSVs with semicolons,
 * as the timeline's "Export CSV" does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachmentName, csvQuery, saveDownload } from '../src/plugins';

describe('attachmentName', () => {
  it('reads filename* in UTF-8 before the plain filename', () => {
    expect(attachmentName(`attachment; filename="Buchungen.csv"; filename*=UTF-8''B%C3%BCcher%20M%C3%A4rz.csv`)).toBe(
      'Bücher März.csv',
    );
    expect(attachmentName('attachment; filename="plain \\"x\\".csv"')).toBe('plain "x".csv');
    expect(attachmentName('attachment; filename=bare.csv')).toBe('bare.csv');
  });

  it('gives undefined without a name', () => {
    expect(attachmentName(null)).toBeUndefined();
    expect(attachmentName('attachment')).toBeUndefined();
  });
});

describe('saveDownload', () => {
  afterEach(() => vi.useRealTimers());

  it('clicks a link in the document that downloads the blob as the name, then revokes its address', () => {
    vi.useFakeTimers();
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const clicked: { download: string; href: string; inDocument: boolean }[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ download: this.download, href: this.href, inDocument: document.body.contains(this) });
    });
    saveDownload(new Blob(['a;b']), 'rows.csv');
    expect(clicked).toEqual([{ download: 'rows.csv', href: 'blob:x', inDocument: true }]);
    expect(document.querySelector('a[download]')).toBeNull();
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:x');
    for (const spy of [create, revoke, click]) spy.mockRestore();
  });
});

describe('csvQuery', () => {
  it('asks German files with semicolons, others with the server’s default', () => {
    expect(csvQuery('de')).toEqual({ locale: 'de', delimiter: 'semicolon' });
    expect(csvQuery('de-AT')).toEqual({ locale: 'de-AT', delimiter: 'semicolon' });
    expect(csvQuery('en')).toEqual({ locale: 'en' });
  });
});
