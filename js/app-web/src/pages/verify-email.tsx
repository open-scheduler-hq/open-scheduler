/**
 * `/verify-email#code=…`: confirms the address, once (StrictMode's second effect included). Only the account's own
 * session may: without it, the page signs in to the account in place (with the second factor in place too), the code
 * kept in memory here, and confirms then; signed in as another account, it says so and offers to sign out, staying
 * here. A provider's sign-in leaves the page, so the code can't come along: that person opens the link again.
 */
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useCapturedCode } from '../routing/use-code';
import { useClients, useSession } from '../session/session';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { PageLinks } from '../ui/page-links';
import { Providers } from '../ui/providers';
import { SecondFactorForm, type SignedInOut, SignInForm } from '../ui/sign-in-form';
import { LinkEnded, SignOutHere } from './emailed';

export function VerifyEmail() {
  const { t, translator } = useI18n();
  const { session, reload, signedIn } = useSession();
  const { app } = useClients();
  const code = useCapturedCode();
  const [result, setResult] = useState<'working' | 'done' | Problem>(code ? 'working' : 'done');
  const [way, setWay] = useState<'sign-in' | 'second-factor'>('sign-in');
  const sent = useRef(false);
  const hasSession = session !== null;

  useEffect(() => {
    if (!code || sent.current) return;
    sent.current = true;
    unwrap(app.POST('/v1/auth/verify-email', { body: { code } })).then(
      () => {
        setResult('done');
        if (hasSession) void reload(); // the session's `email_verified`
      },
      (error: unknown) => {
        const found = problemOf(error);
        if (!found.handled) setResult(found.problem);
      },
    );
  }, [app, code, reload, hasSession]);

  /** Signed in to the account here: the same code again, now with its session. */
  async function signedInThenVerify(answer: SignedInOut) {
    await signedIn(answer);
    if (!code) return;
    try {
      await unwrap(app.POST('/v1/auth/verify-email', { body: { code } }));
      setResult('done');
      void reload();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setResult(found.problem);
    }
  }

  let body: ReactNode;
  if (!code) body = <LinkEnded />;
  else if (result === 'working') body = <p aria-busy="true">{t('app.verify.working')}</p>;
  else if (result === 'done') {
    body = (
      <>
        <Notice kind="success" role="status">
          {t('app.verify.done')}
        </Notice>
        <PageLinks links={[{ to: '/', text: t('app.verify.continue') }]} />
      </>
    );
  } else if (result.code === 'verification.sign_in_required') {
    body = (
      <>
        {session ? (
          <SignOutHere text={t('app.verify.otherAccount', { current: session.user.email })} />
        ) : way === 'sign-in' ? (
          <>
            <p>{t('app.verify.signIn')}</p>
            <SignInForm onSignedIn={signedInThenVerify} onSecondFactor={() => setWay('second-factor')} />
            <Providers next="/" note={t('app.verify.noPassword')} />
          </>
        ) : (
          <SecondFactorForm onSignedIn={signedInThenVerify} onExpired={() => setWay('sign-in')} />
        )}
        <p>{t('app.verify.notYours')}</p>
        <PageLinks links={[{ to: '/forgot-password', text: t('app.signIn.forgot') }]} />
      </>
    );
  } else if (result.code === 'code.invalid') {
    body = <LinkEnded again={{ to: '/settings/profile', text: t('app.verify.newLink') }} />;
  } else body = <Notice kind="error">{translator.formatProblem(result)}</Notice>;

  return (
    <Page title={t('app.verify.title')} card>
      {body}
    </Page>
  );
}
