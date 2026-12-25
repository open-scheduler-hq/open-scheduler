/**
 * The organization: a menu to switch to another when the session has several, its name otherwise (decision 13). Moving
 * through the menu switches nothing until an entry is pressed (WCAG 3.2.2). A phone's header has no room for it: there
 * the person's menu lists the organizations.
 */
import CheckOutlined from '@mui/icons-material/CheckOutlined';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { useSignedIn } from '../session/session';
import { MenuButton } from '../ui/menu-button';
import { SwitcherName } from './switcher-name';

/** A long name breaks rather than widen the menu past a phone's window. */
const BREAKS = { overflowWrap: 'anywhere', whiteSpace: 'normal' } as const;

/** The session's organizations as a menu's entries, the one the person is in marked. */
export function OrganizationItems(props: { organization: string; onChosen(): void }) {
  const { session } = useSignedIn();
  return session.organizations.map((organization) => {
    const here = organization.id === props.organization;
    return (
      <MenuItem
        key={organization.id}
        component={Link}
        to={`/o/${encodeURIComponent(organization.id)}`}
        selected={here}
        aria-current={here ? 'true' : undefined}
        onClick={props.onChosen}
      >
        <ListItemText primary={organization.name} slotProps={{ primary: { sx: BREAKS } }} />
        {here && <CheckOutlined fontSize="small" color="primary" />}
      </MenuItem>
    );
  });
}

export function OrganizationSwitcher(props: { organization: string }) {
  const { t } = useI18n();
  const { session } = useSignedIn();
  const { organizations } = session;
  if (organizations.length < 2) {
    return (
      <Typography component="span" noWrap sx={{ px: 1.25, fontWeight: 550, minWidth: 0 }}>
        {organizations[0]?.name}
      </Typography>
    );
  }
  const name = organizations.find((organization) => organization.id === props.organization)?.name ?? '';
  return (
    <MenuButton
      look="quiet"
      ariaLabel={t('app.shell.switchOrganization', { organization: name })}
      label={<SwitcherName>{name}</SwitcherName>}
    >
      {(close) => <OrganizationItems organization={props.organization} onChosen={close} />}
    </MenuButton>
  );
}
