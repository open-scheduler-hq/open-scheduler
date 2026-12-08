/**
 * Saving a file the API sends (M4 spec §11; M7 part H1 plan, decision 11): its name from `Content-Disposition`, the
 * browser's download through a link, and the query that gives a language's CSV its usual format. The timeline's
 * "Export CSV" and a host's own export screens use the same ones.
 */

/** How long a saved file's object URL lives: long enough for any browser to start the download. */
const REVOKE_AFTER_MS = 60_000;

/** The file name in a `Content-Disposition` header (RFC 6266): `filename*` in UTF-8 over the ASCII `filename`. */
export function attachmentName(header: string | null): string | undefined {
  if (!header) return undefined;
  const extended = /filename\*\s*=\s*UTF-8''([^;\s]+)/i.exec(header)?.[1];
  if (extended) {
    try {
      return decodeURIComponent(extended);
    } catch {
      // not percent-encoded as it should be: the plain name below
    }
  }
  const plain = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/i.exec(header);
  const name = plain?.[1]?.replace(/\\(.)/g, '$1') ?? plain?.[2];
  return name || undefined;
}

/** Saves `blob` as `name` through a link the browser downloads. */
export function saveDownload(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link); // some browsers download only from a link in the document
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}

/**
 * The CSV exports' query for a language: German spreadsheets split on semicolons (a comma is the decimal mark), so
 * German files ask for them; other languages take the server's default, commas.
 */
export function csvQuery(locale: string): { locale: string; delimiter?: 'semicolon' } {
  return locale.toLowerCase().split(/[-_]/)[0] === 'de' ? { locale, delimiter: 'semicolon' } : { locale };
}
