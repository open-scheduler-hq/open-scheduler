/** `/sign-in/second-factor?next=`: the second step of a sign-in with a second factor. */
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import { safeNext, signInPath } from '../routing/next';
import { useSession } from '../session/session';
import { Page } from '../ui/page';
import { PageLinks } from '../ui/page-links';
import { SecondFactorForm, type SignedInOut } from '../ui/sign-in-form';

export function SecondFactor() {
  const { t } = useI18n();
  const { signedIn } = useSession();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const next = safeNext(search.get('next'));
  const [expired, setExpired] = useState(false);

  async function done(answer: SignedInOut) {
    await signedIn(answer);
    navigate(next, { replace: true });
  }

  return (
    <Page title={t('app.secondFactor.title')} card>
      <SecondFactorForm onSignedIn={done} onExpired={() => setExpired(true)} />
      {expired && <PageLinks links={[{ to: signInPath(next), text: t('app.secondFactor.again') }]} />}
    </Page>
  );
}
