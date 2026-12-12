/**
 * A tab left open across an upgrade asks for parts of the old version, which the server no longer has: Vite says so
 * with `vite:preloadError` on the window. Instead of an empty page and an error in the console, a notice offers to
 * load the new version.
 */
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/provider';

export const PRELOAD_ERROR = 'vite:preloadError';

export function NewVersion() {
  const { t } = useI18n();
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const listener = (event: Event) => {
      event.preventDefault(); // the notice says it: no error thrown on top
      setStale(true);
    };
    window.addEventListener(PRELOAD_ERROR, listener);
    return () => window.removeEventListener(PRELOAD_ERROR, listener);
  }, []);
  if (!stale) return null;
  return (
    <div className="notice new-version" role="alert">
      <p>{t('app.newVersion.text')}</p>
      <button type="button" className="button primary" onClick={() => window.location.reload()}>
        {t('app.newVersion.reload')}
      </button>
    </div>
  );
}
