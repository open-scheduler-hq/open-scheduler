import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { Page } from '../ui/page';

export function NotFound() {
  const { t } = useI18n();
  return (
    <Page title={t('app.notFound.title')}>
      <Typography sx={{ mb: 2 }}>{t('app.notFound.text')}</Typography>
      <Button component={Link} to="/">
        {t('app.notFound.home')}
      </Button>
    </Page>
  );
}
