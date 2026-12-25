/** Said to an account that is nobody in People: it has no leave of its own. */
import { useI18n } from '../../i18n/provider';
import { NotInPeople as Said } from '../../people/not-in-people';

export function NotInPeople(props: { organization: string }) {
  const { t } = useI18n();
  return (
    <Said
      organization={props.organization}
      text={t('app.leave.home.notInPeople')}
      link={t('app.leave.home.openPeople')}
    />
  );
}
