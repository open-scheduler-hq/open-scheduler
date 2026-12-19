/**
 * The setup checklist on a product's home page (M10 spec §8.1), for the organization's admins until they put it away:
 * "Invite people" (done once the organization has a second member) and "Try it with sample data" (done once the sample
 * organization is there; shown only to those who may make it, when a product is offered). The products' own parts
 * add their items later.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSignedIn } from '../session/session';
import { browserStorage, checklistDismissed, dismissChecklist } from './remembered';
import { useShell } from './shell-data';

export function Checklist(props: { organization: string }) {
  const shell = useShell();
  const { session } = useSignedIn();
  const [dismissed, setDismissed] = useState(() =>
    checklistDismissed(browserStorage(), session.user.id, props.organization),
  );
  if (!shell?.tenantAdmin || dismissed) return null;
  const dismiss = () => {
    dismissChecklist(browserStorage(), session.user.id, props.organization);
    setDismissed(true);
  };
  return <ChecklistItems organization={props.organization} onDismiss={dismiss} />;
}

function ChecklistItems(props: { organization: string; onDismiss(): void }) {
  const { t } = useI18n();
  const { app } = useClients();
  const members = useApi(
    (signal) => unwrap(app.GET('/v1/organization/members', { params: { query: { limit: 2 } }, signal })),
    [app, props.organization],
  );
  const sample = useApi((signal) => unwrap(app.GET('/v1/sample-organization', { signal })), [app]);
  if (members.loading || sample.loading) return null;
  const base = `/o/${encodeURIComponent(props.organization)}`;
  const invited = (members.data?.items.length ?? 0) > 1;
  const offersSample = sample.data?.may_create === true && sample.data.offered;
  // Done once it's there: theirs, or someone else's they'd ask to join.
  const tried = sample.data?.member === true || (sample.data?.admins.length ?? 0) > 0;
  return (
    <section className="checklist" aria-labelledby="checklist-title">
      <h2 id="checklist-title">{t('app.checklist.title')}</h2>
      <ul>
        <li data-done={invited}>
          {invited ? (
            <span>{t('app.checklist.invite')}</span>
          ) : (
            <Link to={`${base}/admin/members`}>{t('app.checklist.invite')}</Link>
          )}
          {invited && <span className="visually-hidden"> {t('app.checklist.done')}</span>}
        </li>
        {offersSample && (
          <li data-done={tried}>
            {tried ? (
              <span>{t('app.checklist.sample')}</span>
            ) : (
              <Link to={`${base}/admin/products`}>{t('app.checklist.sample')}</Link>
            )}
            {tried && <span className="visually-hidden"> {t('app.checklist.done')}</span>}
          </li>
        )}
      </ul>
      <button type="button" className="link-button" onClick={props.onDismiss}>
        {t('app.checklist.dismiss')}
      </button>
    </section>
  );
}
