/** What the emailed-link pages share: the text of a link that was used or has ended. */
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';

export function LinkEnded(props: { problem?: string | null | undefined }) {
  const { t } = useI18n();
  return (
    <>
      <p>{props.problem ?? t('app.emailed.ended')}</p>
      <p>{t('app.emailed.endedHint')}</p>
      <p>
        <Link to="/">{t('app.notFound.home')}</Link>
      </p>
    </>
  );
}
