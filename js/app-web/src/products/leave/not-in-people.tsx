/** Said to an account that is nobody in People: it has no leave of its own; who runs People gets the way there. */
import { Link } from 'react-router';
import { useI18n } from '../../i18n/provider';
import { canWritePeople, useDirectory } from '../../people/directory';

export function NotInPeople(props: { organization: string }) {
  const { t } = useI18n();
  const mayLink = canWritePeople(useDirectory());
  return (
    <p className="notice leave-not-in-people">
      {t('app.leave.home.notInPeople')}
      {mayLink && (
        <>
          {' '}
          <Link to={`/o/${encodeURIComponent(props.organization)}/people`}>{t('app.leave.home.openPeople')}</Link>
        </>
      )}
    </p>
  );
}
