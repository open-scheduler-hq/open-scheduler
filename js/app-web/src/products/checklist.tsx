/**
 * The setup checklist on a product's home page (M10 spec §8.1), for the organization's admins until they put it away:
 * "Invite people" (done once the organization has a second member) and "Try it with sample data" (done once the sample
 * organization is there; shown only to those who may make it, when a product is offered). Once everything on it is
 * done it goes by itself, for good, as if put away: later visits neither ask nor show it for a moment. The products'
 * own parts add their items later.
 */
import CheckCircleRounded from '@mui/icons-material/CheckCircleRounded';
import RadioButtonUncheckedRounded from '@mui/icons-material/RadioButtonUncheckedRounded';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSignedIn } from '../session/session';
import { wideEdges } from '../ui/page';
import { browserStorage, checklistDismissed, dismissChecklist } from './remembered';
import { useShell } from './shell-data';

/** Over the product's page, between the same edges; the page's own space at its top separates the two. */
const Place = styled('div')(({ theme }) => ({
  padding: '16px 16px 0',
  [theme.breakpoints.down('sm')]: { padding: '12px 12px 0' },
  ...wideEdges(theme),
}));

/** One line where there is room: what to do first, and at its end the button that puts the list away. */
const Started = styled('section')(({ theme }) => {
  const { palette } = theme.vars ?? theme;
  return {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px 24px',
    padding: '10px 10px 10px 20px',
    border: `1px solid ${palette.divider}`,
    borderRadius: 10,
    backgroundColor: palette.background.paper,
    '& ul': {
      display: 'flex',
      flexWrap: 'wrap',
      flex: '1 1 16rem',
      gap: '4px 24px',
      margin: 0,
      padding: 0,
      listStyle: 'none',
    },
    '& li': { display: 'flex', alignItems: 'center', gap: 8, minHeight: 28 },
    '& li svg': { fontSize: 20, color: palette.text.disabled },
    '& li[data-done="true"]': { color: palette.text.secondary },
    '& li[data-done="true"] svg': { color: palette.success.main },
    // On a phone it stands under the steps: its words begin where theirs do, not its box.
    [theme.breakpoints.down('sm')]: { '& > button': { marginInlineStart: -10 } },
  };
});

/** A step: a link to where it's done, or, once it is, its name with a tick. */
function Step(props: { done: boolean; to: string; children: ReactNode }) {
  const { t } = useI18n();
  const { done, to, children } = props;
  return (
    <li data-done={done}>
      {done ? <CheckCircleRounded aria-hidden="true" /> : <RadioButtonUncheckedRounded aria-hidden="true" />}
      {done ? (
        <span>
          {children}
          <span className="visually-hidden"> {t('app.checklist.done')}</span>
        </span>
      ) : (
        <MuiLink component={Link} to={to} sx={{ fontWeight: 550 }}>
          {children}
        </MuiLink>
      )}
    </li>
  );
}

export function Checklist(props: { organization: string }) {
  const shell = useShell();
  const { session } = useSignedIn();
  const [dismissed, setDismissed] = useState(() =>
    checklistDismissed(browserStorage(), session.user.id, props.organization),
  );
  const dismiss = useCallback(() => {
    dismissChecklist(browserStorage(), session.user.id, props.organization);
    setDismissed(true);
  }, [session.user.id, props.organization]);
  if (!shell?.tenantAdmin || dismissed) return null;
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
  const invited = (members.data?.items.length ?? 0) > 1;
  const offersSample = sample.data?.may_create === true && sample.data.offered;
  // Done once it's there: theirs, or someone else's they'd ask to join.
  const tried = sample.data?.member === true || (sample.data?.admins.length ?? 0) > 0;
  const left = !invited || (offersSample && !tried);
  // A read that failed says nothing about its step.
  const done = !left && !!members.data && !!sample.data;
  const { onDismiss } = props;
  useEffect(() => {
    if (done) onDismiss();
  }, [done, onDismiss]);
  if (members.loading || sample.loading || !left) return null;
  const base = `/o/${encodeURIComponent(props.organization)}`;
  return (
    <Place>
      <Started aria-labelledby="checklist-title">
        <Typography id="checklist-title" variant="subtitle1" component="h2">
          {t('app.checklist.title')}
        </Typography>
        <ul>
          <Step done={invited} to={`${base}/admin/members`}>
            {t('app.checklist.invite')}
          </Step>
          {offersSample && (
            <Step done={tried} to={`${base}/admin/products`}>
              {t('app.checklist.sample')}
            </Step>
          )}
        </ul>
        <Button size="small" variant="text" onClick={onDismiss}>
          {t('app.checklist.dismiss')}
        </Button>
      </Started>
    </Place>
  );
}
