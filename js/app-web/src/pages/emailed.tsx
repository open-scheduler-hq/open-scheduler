/** What the emailed-link pages share: the text of a link that was used or has ended, and signing out to use one. */
import Button from '@mui/material/Button';
import { useState } from 'react';
import { useI18n } from '../i18n/provider';
import { useSession } from '../session/session';
import { Notice } from '../ui/notice';
import { PageLinks } from '../ui/page-links';

export function LinkEnded(props: {
  problem?: string | null | undefined;
  /** Where to ask for a new one, before the way home. */
  again?: { to: string; text: string };
}) {
  const { t } = useI18n();
  return (
    <>
      <Notice kind="warning">{props.problem ?? t('app.emailed.ended')}</Notice>
      {/* A refusal's own text says it already. */}
      {!props.problem && <p>{t('app.emailed.endedHint')}</p>}
      <PageLinks links={[...(props.again ? [props.again] : []), { to: '/', text: t('app.notFound.home') }]} />
    </>
  );
}

/** The link is for someone else than who is signed in: `text` says so. Signing out stays here, so its code does too. */
export function SignOutHere(props: { text: string }) {
  const { t } = useI18n();
  const { signOut } = useSession();
  const [failed, setFailed] = useState(false);

  async function out() {
    setFailed(false);
    setFailed(!(await signOut({ stay: true })));
  }

  return (
    <>
      <Notice kind="warning">{props.text}</Notice>
      <Button onClick={() => void out()}>{t('app.invitation.signOut')}</Button>
      {failed && <Notice kind="error">{t('app.shell.signOutFailed')}</Notice>}
    </>
  );
}
