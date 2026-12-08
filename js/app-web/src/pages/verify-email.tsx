/** `/verify-email#code=…`: confirms the address, once (StrictMode's second effect included). */
import type { Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useCapturedCode } from '../routing/use-code';
import { useClients, useSession } from '../session/session';
import { Page } from '../ui/page';
import { LinkEnded } from './emailed';

export function VerifyEmail() {
  const { t, translator } = useI18n();
  const { session, reload } = useSession();
  const { app } = useClients();
  const code = useCapturedCode();
  const [result, setResult] = useState<'working' | 'done' | Problem>(code ? 'working' : 'done');
  const sent = useRef(false);
  const signedIn = session !== null;

  useEffect(() => {
    if (!code || sent.current) return;
    sent.current = true;
    unwrap(app.POST('/v1/auth/verify-email', { body: { code } })).then(
      () => {
        setResult('done');
        if (signedIn) void reload(); // the session's `email_verified`
      },
      (error: unknown) => {
        const found = problemOf(error);
        if (!found.handled) setResult(found.problem);
      },
    );
  }, [app, code, reload, signedIn]);

  let body: ReactNode;
  if (!code) body = <LinkEnded />;
  else if (result === 'working') body = <p aria-busy="true">{t('app.verify.working')}</p>;
  else if (result === 'done') {
    body = (
      <>
        <p role="status">{t('app.verify.done')}</p>
        <p>
          <Link to="/">{t('app.verify.continue')}</Link>
        </p>
      </>
    );
  } else if (result.code === 'verification.sign_in_required') {
    body = (
      <>
        <p>{t(result.code)}</p>
        <p>
          <Link to="/sign-in">{t('app.signIn.submit')}</Link>
        </p>
      </>
    );
  } else if (result.code === 'code.invalid') {
    body = (
      <>
        <LinkEnded />
        <p>
          <Link to="/settings/profile">{t('app.verify.newLink')}</Link>
        </p>
      </>
    );
  } else body = <p role="alert">{translator.formatProblem(result)}</p>;

  return (
    <Page title={t('app.verify.title')} className="narrow">
      {body}
    </Page>
  );
}
