/**
 * Re-authentication: `useConfirm()(action)` runs the action; when the server answers 403
 * `reauth.required`, a dialog asks the person to confirm it's them (the password, with the second factor's code when
 * the account has one), then runs the action once more. An account without a password confirms at a linked
 * provider: the browser goes there and comes back to the page, where the person repeats the action. Cancelling
 * rejects with a problem the connection "handled", so the page shows nothing.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import type { Problem } from '@open-scheduler/core';
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { ApiProblem, problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { away } from '../routing/away';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { Dialog } from '../ui/dialog';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { SecondFactorFields, secondFactorOf } from '../ui/second-factor-fields';
import { SECOND_FACTOR_FIELDS } from '../ui/sign-in-form';

export const REAUTH_REQUIRED = 'reauth.required';

/** Thrown when the person cancels: handled, so nothing shows it. */
export function cancelled(): ApiProblem {
  return new ApiProblem({ status: 403, title: '', code: REAUTH_REQUIRED, detail: '', params: {} }, true);
}

type Ask = () => Promise<void>;

const ConfirmContext = createContext<Ask | null>(null);

export function ConfirmProvider(props: { children: ReactNode }) {
  const [asking, setAsking] = useState<{ resolve(): void; reject(error: unknown): void } | null>(null);
  const waiting = useRef<Promise<void> | null>(null);
  const ask = useCallback<Ask>(() => {
    // Two actions refused at once share one dialog.
    if (waiting.current) return waiting.current;
    const promise = new Promise<void>((resolve, reject) => setAsking({ resolve, reject }));
    waiting.current = promise;
    const done = () => {
      waiting.current = null;
    };
    promise.then(done, done);
    return promise;
  }, []);
  return (
    <ConfirmContext.Provider value={ask}>
      {props.children}
      {asking && (
        <ConfirmDialog
          onConfirmed={() => {
            asking.resolve();
            setAsking(null);
          }}
          onCancel={() => {
            asking.reject(cancelled());
            setAsking(null);
          }}
        />
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): <T>(action: () => Promise<T>) => Promise<T> {
  const ask = useContext(ConfirmContext);
  if (!ask) throw new Error('useConfirm needs a ConfirmProvider above it');
  return useCallback(
    async <T,>(action: () => Promise<T>): Promise<T> => {
      try {
        return await action();
      } catch (error) {
        const found = problemOf(error);
        if (found.handled || found.problem.status !== 403 || found.problem.code !== REAUTH_REQUIRED) throw error;
        await ask();
        return await action();
      }
    },
    [ask],
  );
}

function ConfirmDialog(props: { onConfirmed(): void; onCancel(): void }) {
  const { t } = useI18n();
  const { app } = useClients();
  const state = useApi(
    async (signal) => {
      const [me, identities] = await Promise.all([
        unwrap(app.GET('/v1/me', { signal })),
        unwrap(app.GET('/v1/me/identities', { signal })),
      ]);
      return { me, identities: identities.items };
    },
    [app],
  );
  const cancel = <Button onClick={props.onCancel}>{t('app.cancel')}</Button>;
  return (
    <Dialog title={t('app.confirm.title')} onClose={props.onCancel}>
      {state.data ? (
        state.data.me.has_password ? (
          <PasswordConfirm totp={state.data.me.totp} onConfirmed={props.onConfirmed} cancel={cancel} />
        ) : (
          <ProviderConfirm totp={state.data.me.totp} identities={state.data.identities} cancel={cancel} />
        )
      ) : (
        // Until the account is read, or when it can't be: the person can still leave.
        <>
          <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
            {null}
          </Loaded>
          <Actions>{cancel}</Actions>
        </>
      )}
    </Dialog>
  );
}

function PasswordConfirm(props: { totp: boolean; onConfirmed(): void; cancel: ReactNode }) {
  const { t } = useI18n();
  const { app } = useClients();
  const confirm = async (data: FormData) => {
    const password = String(data.get('password') ?? '');
    await unwrap(app.POST('/v1/auth/confirm', { body: { password, ...secondFactorOf(data) } }));
    props.onConfirmed();
  };
  return (
    <Form
      onSubmit={confirm}
      submit={t('app.confirm.submit')}
      actions={props.cancel}
      codeFields={{ 'auth.invalid': 'password', ...SECOND_FACTOR_FIELDS }}
    >
      <p>{t('app.confirm.text')}</p>
      <Field
        name="password"
        label={t('app.confirm.password')}
        type="password"
        autoComplete="current-password"
        required
      />
      {props.totp && <SecondFactorFields />}
    </Form>
  );
}

/** Not the shared `Form`: a button of it leads to a provider, and there may be several. */
const ProviderForm = styled('form')({ display: 'grid', gap: 18, '& > p': { margin: 0 } });

function ProviderConfirm(props: {
  totp: boolean;
  identities: readonly { provider: string; name: string }[];
  cancel: ReactNode;
}) {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const { pathname, search } = useLocation();
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const start = async (slug: string) => {
    setBusy(true);
    setRefusal(null);
    try {
      const factor = props.totp && form.current ? secondFactorOf(new FormData(form.current)) : {};
      const answer = await unwrap(
        app.POST('/v1/auth/confirm/oidc/{slug}', {
          params: { path: { slug } },
          body: { next: `${pathname}${search}`, ...factor },
        }),
      );
      away.go(answer.redirect);
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
      setBusy(false);
    }
  };
  return (
    <ProviderForm ref={form} onSubmit={(event) => event.preventDefault()} noValidate>
      <p>{t('app.confirm.providerText')}</p>
      {props.totp && <SecondFactorFields />}
      {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
      <Actions>
        {props.identities.map((identity) => (
          <Button
            key={identity.provider}
            variant="contained"
            color="primary"
            disabled={busy}
            onClick={() => void start(identity.provider)}
          >
            {t('app.confirm.withProvider', { name: identity.name })}
          </Button>
        ))}
        {props.cancel}
      </Actions>
    </ProviderForm>
  );
}
