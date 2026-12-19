/**
 * `/o/<org>/start`: the first run's steps after the account (M10 spec §8.1), for the organization's admins.
 *
 * 1. Your company: its country and region (public holidays), time zone and language, filled from the browser.
 * 2. Products: each product the installation offers, added through its wizard, or left for later.
 * 3. People: invite them now, or later (part B adds importing a list and adding them by hand).
 *
 * Then the first product's home, with the checklist. Each step comes from what the server has (the company step until
 * the organization has a time zone) and the address (`?step=products|people`), so a reload resumes where it was.
 */
import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { TimeZoneField } from '../admin/time-zone';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { localeRegion } from '../pages/place-defaults';
import { keyOrText } from '../plugins/load';
import { useShell } from '../products/shell-data';
import { ProductWizard } from '../products/wizard';
import { useClients } from '../session/session';
import { SelectField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';

type Step = 'company' | 'products' | 'people';

export function StartPage() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const { app } = useClients();
  const shell = useShell();
  const [search, setSearch] = useSearchParams();
  const organization = useApi((signal) => unwrap(app.GET('/v1/organization', { signal })), [app, org]);
  if (shell && !shell.loading && !shell.tenantAdmin) return <Navigate to={`/o/${encodeURIComponent(org)}`} replace />;
  const asked = search.get('step');
  const step: Step =
    organization.data && organization.data.time_zone === null ? 'company' : asked === 'people' ? 'people' : 'products';
  const go = (next: Step) => setSearch({ step: next });
  return (
    <Page title={t('app.start.title')}>
      <ol className="steps" aria-label={t('app.start.steps')}>
        {(['company', 'products', 'people'] as const).map((item) => (
          <li key={item} aria-current={item === step ? 'step' : undefined}>
            {t(`app.start.step.${item}`)}
          </li>
        ))}
      </ol>
      <Loaded loading={organization.loading} problem={organization.problem} reload={organization.reload}>
        {step === 'company' && organization.data && (
          <CompanyStep
            onDone={() => {
              organization.reload();
              go('products');
            }}
          />
        )}
        {step === 'products' && <ProductsStep onDone={() => go('people')} />}
        {step === 'people' && <PeopleStep organization={org} />}
      </Loaded>
    </Page>
  );
}

/** Step 1: the organization's basics, through the organization's settings. */
function CompanyStep(props: { onDone(): void }) {
  const { t, tag, language } = useI18n();
  const { app, library } = useClients();
  const countries = useApi((signal) => unwrap(library.GET('/v1/holidays/countries', { signal })), [library]);
  const guessed = localeRegion(tag);
  const known = new Set((countries.data ?? []).map((country) => country.code));
  const [country, setCountry] = useState<string | null>(null);
  const chosen = country ?? (guessed && known.has(guessed) ? guessed : '');
  const regions = useApi(
    (signal) =>
      chosen
        ? unwrap(library.GET('/v1/holidays/countries/{code}', { params: { path: { code: chosen } }, signal }))
        : Promise.resolve(null),
    [library, chosen],
  );
  const names = new Intl.DisplayNames([tag], { type: 'region' });
  const countryOptions = [
    { value: '', label: t('app.start.noCountry') },
    ...(countries.data ?? [])
      .map((item) => ({ value: item.code, label: names.of(item.code) ?? item.code }))
      .sort((a, b) => a.label.localeCompare(b.label, tag)),
  ];
  const regionOptions = [
    { value: '', label: t('app.start.wholeCountry') },
    ...(regions.data?.regions ?? []).map((region) => ({ value: region.code, label: region.name })),
  ];
  const save = async (data: FormData) => {
    const text = (name: string) => String(data.get(name) ?? '');
    await unwrap(
      app.PATCH('/v1/organization', {
        body: {
          country: text('country') || null,
          region: text('region') || null,
          time_zone: text('time_zone'),
          language: text('language') === 'de' ? 'de' : 'en',
        },
      }),
    );
    props.onDone();
  };
  return (
    <section aria-labelledby="start-company">
      <h2 id="start-company">{t('app.start.step.company')}</h2>
      <p>{t('app.start.companyText')}</p>
      <Loaded loading={countries.loading} problem={countries.problem} reload={countries.reload}>
        <Form onSubmit={save} submit={t('app.start.continue')}>
          <SelectField
            name="country"
            label={t('app.start.country')}
            options={countryOptions}
            value={chosen}
            onChange={(event) => setCountry(event.currentTarget.value)}
          />
          {chosen && regionOptions.length > 1 && (
            <SelectField
              key={chosen}
              name="region"
              label={t('app.start.region')}
              options={regionOptions}
              defaultValue=""
            />
          )}
          <TimeZoneField name="time_zone" label={t('app.start.timeZone')} />
          <SelectField
            name="language"
            label={t('app.start.language')}
            hint={t('app.start.languageHint')}
            options={[
              { value: 'en', label: 'English' },
              { value: 'de', label: 'Deutsch' },
            ]}
            defaultValue={language === 'de' ? 'de' : 'en'}
          />
        </Form>
      </Loaded>
    </section>
  );
}

/** Step 2: the products, each added through its wizard, or left for Admin → Products. */
function ProductsStep(props: { onDone(): void }) {
  const { t } = useI18n();
  const { app } = useClients();
  const shell = useShell();
  const listed = useApi((signal) => unwrap(app.GET('/v1/products', { signal })), [app]);
  const [adding, setAdding] = useState<string | null>(null);
  const products = listed.data ?? [];
  const added = () => {
    setAdding(null);
    listed.reload();
    shell?.reload();
  };
  return (
    <section aria-labelledby="start-products">
      <h2 id="start-products">{t('app.start.step.products')}</h2>
      <Loaded loading={listed.loading && !listed.data} problem={listed.problem} reload={listed.reload}>
        {products.length === 0 ? (
          <p>{t('app.start.noProducts')}</p>
        ) : (
          <>
            <p>{t('app.start.productsText')}</p>
            <ul className="cards product-cards">
              {products.map((product) => (
                <li key={product.id} className="card">
                  <h3>{keyOrText(t, product.name)}</h3>
                  <p>{keyOrText(t, product.description)}</p>
                  {product.added ? (
                    <p className="product-status">{t('app.start.added')}</p>
                  ) : adding === product.id ? (
                    <ProductWizard product={product} onAdded={added} />
                  ) : (
                    <button type="button" className="button" onClick={() => setAdding(product.id)}>
                      {t('app.products.add')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="form-actions">
          <button type="button" className="button primary" onClick={props.onDone}>
            {products.some((product) => product.added) ? t('app.start.continue') : t('app.start.later')}
          </button>
        </div>
      </Loaded>
    </section>
  );
}

/** Step 3: people. */
function PeopleStep(props: { organization: string }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const shell = useShell();
  const base = `/o/${encodeURIComponent(props.organization)}`;
  return (
    <section aria-labelledby="start-people">
      <h2 id="start-people">{t('app.start.step.people')}</h2>
      <p>{t('app.start.peopleText')}</p>
      <p>
        <Link to={`${base}/admin/members`}>{t('app.start.invite')}</Link>
      </p>
      <div className="form-actions">
        <button
          type="button"
          className="button primary"
          onClick={() => {
            shell?.reload();
            navigate(base);
          }}
        >
          {t('app.start.finish')}
        </button>
      </div>
    </section>
  );
}
