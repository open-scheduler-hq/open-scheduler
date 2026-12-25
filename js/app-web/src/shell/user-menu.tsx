/**
 * The person's menu, behind their initials: account settings, all their bookings and notification settings (in an
 * organization), the organization's administration (for its admins and for a workspace's admins) and the instance's
 * (for instance admins), and signing out. On a phone it has what the header has no room for, too: the organizations
 * first, and light, dark or auto.
 */
import AdminPanelSettingsOutlined from '@mui/icons-material/AdminPanelSettingsOutlined';
import DnsOutlined from '@mui/icons-material/DnsOutlined';
import EventNoteOutlined from '@mui/icons-material/EventNoteOutlined';
import LogoutOutlined from '@mui/icons-material/LogoutOutlined';
import ManageAccountsOutlined from '@mui/icons-material/ManageAccountsOutlined';
import NotificationsNoneOutlined from '@mui/icons-material/NotificationsNoneOutlined';
import Alert from '@mui/material/Alert';
import Avatar from '@mui/material/Avatar';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../i18n/provider';
import { useSignedIn } from '../session/session';
import { MenuButton } from '../ui/menu-button';
import { ModeItems } from './mode-switch';
import { OrganizationItems } from './organization-switcher';

/** "AM" for Alex Morgan; the first letter of an email or of a single name. */
export function initials(name: string): string {
  const words = name
    .replace(/@.*/, '')
    .split(/[\s._-]+/)
    .filter(Boolean);
  const [first, last] = [words[0], words.length > 1 ? words.at(-1) : undefined];
  // By characters, not by code units: a name may begin with one that takes two.
  return [first, last]
    .map((word) => [...(word ?? '')][0] ?? '')
    .join('')
    .toUpperCase();
}

export function UserMenu(props: { organization: string | null; admin?: boolean; narrow?: boolean }) {
  const { session } = useSignedIn();
  const { display_name: called, email } = session.user;
  const name = called || email;
  return (
    <MenuButton
      look="icon"
      ariaLabel={name}
      label={
        <Avatar sx={{ width: 30, height: 30, bgcolor: 'primary.main', color: 'primary.contrastText' }}>
          {initials(name)}
        </Avatar>
      }
    >
      {(close) => (
        <Entries {...props} close={close}>
          <Box sx={{ px: 1.25, pt: 0.75, pb: 1 }}>
            <Typography variant="subtitle1" noWrap>
              {name}
            </Typography>
            {called && (
              <Typography variant="body2" noWrap sx={{ color: 'text.secondary' }}>
                {email}
              </Typography>
            )}
          </Box>
        </Entries>
      )}
    </MenuButton>
  );
}

function Entries(props: {
  organization: string | null;
  admin?: boolean;
  narrow?: boolean;
  close(): void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const { session, signOut } = useSignedIn();
  const [failed, setFailed] = useState(false);
  const { close, organization } = props;
  const base = organization === null ? null : `/o/${encodeURIComponent(organization)}`;
  const out = async () => {
    setFailed(false);
    setFailed(!(await signOut()));
  };
  const entry = (to: string, label: string, icon: ReactNode) => (
    <MenuItem component={Link} to={to} onClick={close}>
      <ListItemIcon>{icon}</ListItemIcon>
      <ListItemText primary={label} />
    </MenuItem>
  );
  return (
    <>
      {props.children}
      <Divider sx={{ my: 0.5 }} />
      {props.narrow && organization !== null && (
        <>
          <Box role="group" aria-label={t('app.shell.organization')}>
            {session.organizations.length > 1 ? (
              <OrganizationItems organization={organization} onChosen={close} />
            ) : (
              <Typography sx={{ px: 1.25, py: 0.75, fontWeight: 550, overflowWrap: 'anywhere' }}>
                {session.organizations[0]?.name}
              </Typography>
            )}
          </Box>
          <Divider sx={{ my: 0.5 }} />
        </>
      )}
      {entry('/settings/profile', t('app.shell.account'), <ManageAccountsOutlined fontSize="small" />)}
      {base && entry(`${base}/my`, t('app.shell.myBookings'), <EventNoteOutlined fontSize="small" />)}
      {base &&
        entry(
          `${base}/settings/notifications`,
          t('app.shell.notificationSettings'),
          <NotificationsNoneOutlined fontSize="small" />,
        )}
      {base &&
        props.admin &&
        entry(`${base}/admin`, t('app.shell.administration'), <AdminPanelSettingsOutlined fontSize="small" />)}
      {session.instance_admin &&
        entry('/admin', t('app.shell.instanceAdministration'), <DnsOutlined fontSize="small" />)}
      <Divider sx={{ my: 0.5 }} />
      {props.narrow && (
        <>
          <Box role="group" aria-label={t('app.mode.label')}>
            <ModeItems onChosen={close} />
          </Box>
          <Divider sx={{ my: 0.5 }} />
        </>
      )}
      <MenuItem onClick={() => void out()}>
        <ListItemIcon>
          <LogoutOutlined fontSize="small" />
        </ListItemIcon>
        <ListItemText primary={t('app.shell.signOut')} />
      </MenuItem>
      {failed && (
        <Alert severity="error" sx={{ mt: 0.5 }}>
          {t('app.shell.signOutFailed')}
        </Alert>
      )}
    </>
  );
}
