/**
 * "Try it with sample data" (M10 spec §8.3): a separate "Sample company" with every product and its sample data, one
 * per installation, for those who may create organizations. Its members open it; others who may make one learn whom
 * to ask; everyone else sees nothing. Once made, it opens on Resource planning's Schedule, the one timeline for people
 * and their leave (kept as the product used last: the organization's page goes there while Planning shows, else to
 * the first product of the list).
 */
import ArrowForwardOutlined from '@mui/icons-material/ArrowForwardOutlined';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { SampleOrganizationOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSignedIn } from '../session/session';
import { Notice } from '../ui/notice';
import { browserStorage, rememberProduct } from './remembered';

/** Apart from the products above it: an offer, not one of them. */
const SampleCard = styled(Card)({
  display: 'grid',
  justifyItems: 'start',
  gap: 14,
  maxWidth: '44rem',
  marginTop: 32,
  padding: 18,
  '& > .MuiAlert-root': { justifySelf: 'stretch' },
}) as typeof Card;

const SampleText = styled('p')({ margin: 0, color: 'var(--mui-palette-text-secondary)' });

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
    <SampleCard component="section" aria-labelledby="sample-title">
      <Typography variant="h2" id="sample-title">
        {t('app.sample.title')}
      </Typography>
      {found.member && found.id ? (
        <>
          {found.incomplete && (
            <Notice
              kind="warning"
              role="status"
              action={
                <Button size="small" variant="text" loading={busy} onClick={() => void make()}>
                  {t('app.sample.finish')}
                </Button>
              }
            >
              {t('app.sample.incomplete')}
            </Notice>
          )}
          <Button component={Link} to={`/o/${encodeURIComponent(found.id)}`} endIcon={<ArrowForwardOutlined />}>
            {t('app.sample.open')}
          </Button>
        </>
      ) : found.admins.length > 0 ? (
        <SampleText>{t('app.sample.askAdmins', { names: found.admins.join(', ') })}</SampleText>
      ) : (
        <>
          <SampleText>{t('app.sample.text')}</SampleText>
          <Button loading={busy} onClick={() => void make()}>
            {t('app.sample.try')}
          </Button>
        </>
      )}
      {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
    </SampleCard>
  );
}
