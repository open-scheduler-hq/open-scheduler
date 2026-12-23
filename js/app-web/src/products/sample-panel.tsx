/**
 * "Try it with sample data" (M10 spec §8.3): a separate "Sample company" with every product and its sample data, one
 * per installation, for those who may create organizations. Its members open it; others who may make one learn whom
 * to ask; everyone else sees nothing. Once made, it opens on Resource planning's Schedule, the one timeline for people
 * and their leave (kept as the product used last: the organization's page goes there while Planning shows, else to
 * the first product by id).
 */

import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { SampleOrganizationOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSignedIn } from '../session/session';
import { browserStorage, rememberProduct } from './remembered';

/** The product a sample company opens on. */
const FIRST_PRODUCT = 'products.planning';

export function SamplePanel() {
  const { t, language, translator } = useI18n();
  const { app } = useClients();
  const { session, reload } = useSignedIn();
  const navigate = useNavigate();
  const state = useApi((signal) => unwrap(app.GET('/v1/sample-organization', { signal })), [app]);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  // The answer of the last "make" or "finish", over the read: it says what it made.
  const [answered, setAnswered] = useState<SampleOrganizationOut | null>(null);
  const found = answered ?? state.data;
  if (!found?.offered || (!found.may_create && !found.member)) return null;

  const make = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      const made = await unwrap(
        app.POST('/v1/sample-organization', { body: { language: language === 'de' ? 'de' : 'en' } }),
      );
      await reload(); // the session's organizations now hold it
      if (made.incomplete) {
        // Not everything could be made: say so here, with "Finish" and the way in, rather than open a part of it.
        setAnswered(made);
        setBusy(false);
        return;
      }
      if (made.id) rememberProduct(browserStorage(), session.user.id, made.id, FIRST_PRODUCT);
      navigate(`/o/${encodeURIComponent(made.id ?? '')}`);
    } catch (error) {
      const problem = problemOf(error);
      setBusy(false);
      if (!problem.handled) setRefusal(problem.problem);
      state.reload();
    }
  };

  return (
    <section className="admin-section sample-panel" aria-labelledby="sample-title">
      <h2 id="sample-title">{t('app.sample.title')}</h2>
      {found.member && found.id ? (
        <>
          {found.incomplete && (
            <>
              <p role="status">{t('app.sample.incomplete')}</p>
              <button type="button" className="button" disabled={busy} onClick={() => void make()}>
                {t('app.sample.finish')}
              </button>
            </>
          )}
          <p>
            <Link to={`/o/${encodeURIComponent(found.id)}`}>{t('app.sample.open')}</Link>
          </p>
        </>
      ) : found.admins.length > 0 ? (
        <p>{t('app.sample.askAdmins', { names: found.admins.join(', ') })}</p>
      ) : (
        <>
          <p>{t('app.sample.text')}</p>
          <button type="button" className="button" disabled={busy} onClick={() => void make()}>
            {t('app.sample.try')}
          </button>
        </>
      )}
      {refusal && (
        <p className="notice problem" role="alert">
          {translator.formatProblem(refusal)}
        </p>
      )}
    </section>
  );
}
