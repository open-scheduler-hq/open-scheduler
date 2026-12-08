import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { Page } from '../ui/page';

export function NotFound() {
  const { t } = useI18n();
  return (
    <Page title={t('app.notFound.title')}>
      <p>{t('app.notFound.text')}</p>
      <p>
        <Link to="/">{t('app.notFound.home')}</Link>
      </p>
    </Page>
  );
}
