import Button from '@mui/material/Button';
import { useI18n } from '../i18n/provider';
import { Notice } from '../ui/notice';

/** The organization's plugins couldn't be read, so neither can the page that is one of them: "Try again". */
export function PluginsFailed(props: { onRetry(): void }) {
  const { t } = useI18n();
  return (
    <Notice
      kind="error"
      action={
        <Button size="small" variant="text" onClick={props.onRetry}>
          {t('app.retry')}
        </Button>
      }
    >
      {t('app.plugins.failed')}
    </Notice>
  );
}
