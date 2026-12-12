/**
 * The setup's last step, "Start with the sample workspaces" (M8 spec §8.4; part G plan, decision 15): the installed
 * templates, each ticked unless it needs a value it has no default for, and the sample bookings on. "Start" applies
 * the ticked ones one after another in the setup's language and says how each went: one refused leaves the others.
 * "Skip" leaves the organization empty. Mounted once the new session is there, so each request names the
 * organization.
 */
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { TemplateSummaryOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Page } from '../ui/page';
import { browserZone, localeRegion, placeValues, withoutUnknownZone } from './place-defaults';

type Outcome = { done: true } | { done: false; message: string };

/** Whether a template starts ticked: each required parameter has a default. */
export function startsTicked(template: TemplateSummaryOut): boolean {
  const defaults: Readonly<Record<string, unknown>> = template.defaults ?? {};
  return template.parameters.every((parameter) => !parameter.required || defaults[parameter.key] != null);
}

export function SetupSamples() {
  const { t, tag, translator } = useI18n();
  const { library } = useClients();
  const navigate = useNavigate();
  const templates = useApi(
    (signal) => unwrap(library.GET('/v1/templates', { params: { query: { locale: tag } }, signal })),
    [library, tag],
  );
  const countries = useApi((signal) => unwrap(library.GET('/v1/holidays/countries', { signal })), [library]);
  const [ticks, setTicks] = useState<Readonly<Record<string, boolean>>>({});
  const [samples, setSamples] = useState(true);
  const [started, setStarted] = useState(false);
  const [finished, setFinished] = useState(false);
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, Outcome>>>({});
  const starting = useRef(false); // a second click before the first render is dropped too
  const listed = templates.data ?? [];
  const ticked = (template: TemplateSummaryOut) => ticks[template.id] ?? startsTicked(template);
  const open = () => navigate('/', { replace: true });

  const start = async () => {
    if (starting.current) return;
    starting.current = true;
    setStarted(true);
    const place = {
      zone: browserZone(),
      region: localeRegion(tag),
      countries: new Set((countries.data ?? []).map((country) => country.code)),
    };
    for (const template of listed.filter(ticked)) {
      const keys = template.parameters.map((parameter) => parameter.key);
      let outcome: Outcome;
      const apply = (parameters: Record<string, string>) =>
        unwrap(
          library.POST('/v1/templates/apply', { body: { template: template.id, locale: tag, samples, parameters } }),
        );
      const parameters = placeValues(keys, place);
      try {
        try {
          await apply(parameters);
        } catch (error) {
          // A browser zone the server doesn't know: once more with the template's own (review).
          const fewer = withoutUnknownZone(parameters, problemOf(error).problem);
          if (!fewer) throw error;
          await apply(fewer);
        }
        outcome = { done: true };
      } catch (error) {
        outcome = { done: false, message: translator.formatProblem(problemOf(error).problem) };
      }
      setOutcomes((before) => ({ ...before, [template.id]: outcome }));
    }
    setFinished(true);
  };

  if (templates.loading) return <Page title={t('app.setup.samples.title')} />;

  if (listed.length === 0) {
    return (
      <Page title={t('app.setup.samples.title')}>
        <p>{t('app.setup.samples.none')}</p>
        <button type="button" className="button primary" onClick={open}>
          {t('app.setup.samples.continue')}
        </button>
      </Page>
    );
  }

  return (
    <Page title={t('app.setup.samples.title')}>
      <p>{t('app.setup.samples.text')}</p>
      <fieldset className="field field-group" disabled={started}>
        <legend>{t('app.setup.samples.templates')}</legend>
        {listed.map((template) => (
          <div key={template.id}>
            <label className="choice">
              <input
                type="checkbox"
                checked={ticked(template)}
                onChange={(event) => {
                  const on = event.currentTarget.checked;
                  setTicks((before) => ({ ...before, [template.id]: on }));
                }}
              />{' '}
              {template.name}
            </label>
            {template.description && <p className="field-hint">{template.description}</p>}
          </div>
        ))}
        <label className="choice">
          <input type="checkbox" checked={samples} onChange={(event) => setSamples(event.currentTarget.checked)} />{' '}
          {t('app.setup.samples.samples')}
        </label>
      </fieldset>
      {Object.keys(outcomes).length > 0 && (
        <ul className="setup-outcomes">
          {listed
            .filter((template) => outcomes[template.id])
            .map((template) => {
              const outcome = outcomes[template.id] as Outcome;
              return outcome.done ? (
                <li key={template.id}>{t('app.setup.samples.done', { name: template.name })}</li>
              ) : (
                <li key={template.id} role="alert">
                  {t('app.setup.samples.failed', { name: template.name, message: outcome.message })}
                </li>
              );
            })}
        </ul>
      )}
      <div className="form-actions">
        {finished ? (
          <button type="button" className="button primary" onClick={open}>
            {t('app.setup.samples.continue')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="button primary"
              // Not before the countries are read: a click then would drop the country (review).
              disabled={started || countries.loading || !listed.some(ticked)}
              onClick={() => void start()}
            >
              {t('app.setup.samples.start')}
            </button>
            <button type="button" className="button" disabled={started} onClick={open}>
              {t('app.setup.samples.skip')}
            </button>
          </>
        )}
      </div>
    </Page>
  );
}
