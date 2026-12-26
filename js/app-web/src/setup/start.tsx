/**
 * `/o/<org>/start`: the first run's steps after the account (M10 spec §8.1), for the organization's admins.
 *
 * 1. Your company: its country and region (public holidays), time zone and language, filled from the browser.
 * 2. Products: each product the installation offers, added through its wizard, or left for later.
 * 3. People: import a list, add people by hand, invite them (on People), or later; without People, invite members.
 *
 * Then the first product's home, with the checklist. Each step comes from what the server has (the company step until
 * the organization has a time zone) and the address (`?step=products|people`), so a reload resumes where it was.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import CheckOutlined from '@mui/icons-material/CheckOutlined';
import ChevronRightOutlined from '@mui/icons-material/ChevronRightOutlined';
import MailOutlined from '@mui/icons-material/MailOutlined';
import PersonAddOutlined from '@mui/icons-material/PersonAddOutlined';
import UploadFileOutlined from '@mui/icons-material/UploadFileOutlined';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { type ReactNode, useId, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { useFocusLater } from '../admin/list';
import { TimeZoneField } from '../admin/time-zone';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { keyOrText, nameOf } from '../plugins/load';
import { ProductCard, ProductCards } from '../products/product-card';
import { useShell } from '../products/shell-data';
import { ProductWizard } from '../products/wizard';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { CountryRegionFields } from '../ui/country-region';
import { Empty } from '../ui/empty';
import { SelectField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page, Readable } from '../ui/page';
import { Steps } from '../ui/steps';

const STEPS = ['company', 'products', 'people'] as const;
type Step = (typeof STEPS)[number];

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
    <Page title={t('app.start.title')} wide>
      <Readable>
        <Steps
          label={t('app.start.steps')}
          steps={STEPS.map((item) => t(`app.start.step.${item}`))}
          current={STEPS.indexOf(step)}
        />
        <Loaded loading={organization.loading} problem={organization.problem} reload={organization.reload}>
          {step === 'company' && organization.data && (
            <CompanyStep
              onDone={() => {
                organization.reload();
                shell?.reload(); // the basics set People up: the shell reads it again
                go('products');
              }}
            />
          )}
          {step === 'products' && <ProductsStep onDone={() => go('people')} />}
          {step === 'people' && <PeopleStep organization={org} />}
        </Loaded>
      </Readable>
    </Page>
  );
}

const Section = styled('section')({ display: 'grid', gap: 20 });

/** A step: its name, what it is about, and what there is to do. */
function StepSection(props: { title: string; text?: string; children: ReactNode }) {
  const title = useId();
  return (
    <Section aria-labelledby={title}>
      <div>
        <Typography variant="h2" id={title}>
          {props.title}
        </Typography>
        {props.text && (
          <Typography sx={{ color: 'text.secondary', mt: 0.5, maxWidth: '44rem' }}>{props.text}</Typography>
        )}
      </div>
      {props.children}
    </Section>
  );
}

/** Step 1: the organization's basics, through the organization's settings. */
function CompanyStep(props: { onDone(): void }) {
  const { t, language } = useI18n();
  const { app } = useClients();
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
    <StepSection title={t('app.start.step.company')} text={t('app.start.companyText')}>
      <Form onSubmit={save} submit={t('app.start.continue')}>
        <CountryRegionFields country={null} region={null} nameCountry="country" nameRegion="region" guess />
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
    </StepSection>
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
  const some = products.some((product) => product.added);
  const next = useRef<HTMLButtonElement>(null);
  const later = useFocusLater();
  const added = (open: boolean) => {
    listed.reload();
    shell?.reload();
    if (!open) return;
    setAdding(null);
    later(() => next.current?.focus()); // the button that opened the wizard goes
  };
  // The products' names are their plugins' texts: until those are read, there would only be their codes to show.
  const loading = (listed.loading && !listed.data) || shell?.named === false;
  return (
    <StepSection
      title={t('app.start.step.products')}
      {...(products.length > 0 ? { text: t('app.start.productsText') } : {})}
    >
      <Loaded loading={loading} problem={listed.problem} reload={listed.reload}>
        {products.length === 0 ? (
          <Empty title={t('app.start.noProducts')} />
        ) : (
          <ProductCards>
            {products.map((product) => (
              <ProductCard
                key={product.id}
                name={nameOf(t, product.name, 'product')}
                description={keyOrText(t, product.description)}
              >
                {product.added ? (
                  <Chip
                    size="small"
                    color="success"
                    variant="outlined"
                    icon={<CheckOutlined />}
                    label={t('app.start.added')}
                  />
                ) : (
                  <Button color="primary" startIcon={<AddOutlined />} onClick={() => setAdding(product.id)}>
                    {t('app.products.add')}
                  </Button>
                )}
                {!product.added && adding === product.id && (
                  <ProductWizard product={product} onAdded={added} onCancel={() => setAdding(null)} />
                )}
              </ProductCard>
            ))}
          </ProductCards>
        )}
        <Actions>
          {/* The main button once there is a product to go on with; before, adding one is what the page is for. */}
          <Button ref={next} {...(some ? { variant: 'contained', color: 'primary' } : {})} onClick={props.onDone}>
            {some ? t('app.start.continue') : t('app.start.later')}
          </Button>
        </Actions>
      </Loaded>
    </StepSection>
  );
}

/** Step 3: people. */
function PeopleStep(props: { organization: string }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const shell = useShell();
  const base = `/o/${encodeURIComponent(props.organization)}`;
  const ready = shell?.directory?.ready === true;
  const ways = ready
    ? [
        { to: `${base}/people/import`, text: t('app.start.importPeople'), Icon: UploadFileOutlined },
        { to: `${base}/people/new`, text: t('app.start.addPeople'), Icon: PersonAddOutlined },
        { to: `${base}/people`, text: t('app.start.invite'), Icon: MailOutlined },
      ]
    : [{ to: `${base}/admin/members`, text: t('app.start.invite'), Icon: MailOutlined }];
  return (
    <StepSection
      title={t('app.start.step.people')}
      text={t(ready ? 'app.start.peopleReadyText' : 'app.start.peopleText')}
    >
      <Card sx={{ maxWidth: '28rem' }}>
        <List disablePadding>
          {ways.map((way, index) => (
            <ListItem key={way.to} disablePadding divider={index < ways.length - 1}>
              <ListItemButton component={Link} to={way.to} sx={{ borderRadius: 0, minHeight: 52, gap: 1.5 }}>
                <ListItemIcon>
                  <way.Icon fontSize="small" />
                </ListItemIcon>
                <ListItemText primary={way.text} />
                <ChevronRightOutlined fontSize="small" sx={{ color: 'text.secondary' }} />
              </ListItemButton>
            </ListItem>
          ))}
        </List>
      </Card>
      <Actions>
        <Button
          variant="contained"
          color="primary"
          onClick={() => {
            shell?.reload();
            navigate(base);
          }}
        >
          {t('app.start.finish')}
        </Button>
      </Actions>
    </StepSection>
  );
}
