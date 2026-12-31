/**
 * Admin → Products (`/o/<org>/admin/products`, M10 spec §2.3, §8.2): each product the installation offers, with its
 * description and whether the organization has it. "Add" opens the product's wizard, then the product; until the
 * organization has a time zone, the page leads to the first run's steps instead, which ask for it. An added one is
 * switched off (its pages hide from everyone, its data stays) and on again, or its data deleted after its name is
 * typed. Below, "Try it with sample data".
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { ProductStateOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { keyOrText, nameOf } from '../plugins/load';
import { productBase } from '../products/addresses';
import { ProductCard, ProductCards } from '../products/product-card';
import { SamplePanel } from '../products/sample-panel';
import { useShell } from '../products/shell-data';
import { ProductWizard } from '../products/wizard';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { Dialog } from '../ui/dialog';
import { Empty } from '../ui/empty';
import { Field } from '../ui/field';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Tag } from '../ui/tag';

export function AdminProductsPage() {
  const { t } = useI18n();
  const { app } = useClients();
  const { org = '' } = useParams();
  const listed = useApi((signal) => unwrap(app.GET('/v1/products', { signal })), [app, org]);
  const organization = useApi((signal) => unwrap(app.GET('/v1/organization', { signal })), [app, org]);
  // A product takes the company's country and time zone as it is added: without them its days would be UTC's.
  const nowhere = organization.data?.time_zone === null;
  const products = listed.data ?? [];
  // A product's name and description are its plugin's texts: until those are read there would only be their codes.
  const unnamed = useShell()?.named === false;
  return (
    <Page title={t('app.products.title')}>
      <p>{t('app.products.text')}</p>
      <Loaded
        loading={listed.loading || (listed.problem === null && (unnamed || organization.loading))}
        problem={listed.problem}
        reload={listed.reload}
      >
        {products.length === 0 ? (
          <Empty title={t('app.products.none')} />
        ) : (
          <>
            {nowhere && products.some((product) => !product.added) && (
              <Notice
                kind="info"
                action={
                  <Button component={Link} to={`/o/${encodeURIComponent(org)}/start`} color="inherit">
                    {t('app.start.title')}
                  </Button>
                }
              >
                {t('app.products.whereFirst')}
              </Notice>
            )}
            <ProductCards>
              {products.map((product) => (
                <Offer
                  key={product.id}
                  organization={org}
                  product={product}
                  addable={!nowhere}
                  changed={listed.reload}
                />
              ))}
            </ProductCards>
          </>
        )}
      </Loaded>
      <SamplePanel />
    </Page>
  );
}

/** One product: its state, and what can be done with it. */
function Offer(props: { organization: string; product: ProductStateOut; addable: boolean; changed(): void }) {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const shell = useShell();
  const navigate = useNavigate();
  const { product, organization } = props;
  const [adding, setAdding] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const name = nameOf(t, product.name, 'product');
  const path = { params: { path: { product_id: product.id } } };

  const changed = () => {
    props.changed();
    shell?.reload();
  };
  const run = async (send: () => Promise<unknown>) => {
    setRefusal(null);
    try {
      await send();
      changed();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };
  const status = !product.added
    ? t('app.products.notAdded')
    : product.enabled
      ? t('app.products.on')
      : t('app.products.off');
  const send = (enabled: boolean) => () =>
    void run(() => unwrap(app.PATCH('/v1/products/{product_id}', { ...path, body: { enabled } })));
  return (
    <ProductCard name={name} description={keyOrText(t, product.description)} heading="h2">
      <Foot>
        <Tag wrap tone={product.added && product.enabled ? 'success' : undefined}>
          {status}
        </Tag>
        {!product.added && props.addable && (
          <Button variant="contained" color="primary" onClick={() => setAdding(true)}>
            {t('app.products.add')}
          </Button>
        )}
        {!product.added && adding && (
          <ProductWizard
            product={product}
            onAdded={(open) => {
              changed();
              if (open) navigate(productBase(organization, product.id));
            }}
            onCancel={() => setAdding(false)}
          />
        )}
        {product.added && (
          <Actions>
            {product.enabled && (
              <Button component={Link} to={productBase(organization, product.id)}>
                {t('app.products.open')}
              </Button>
            )}
            {product.enabled ? (
              <ConfirmButton
                label={t('app.products.switchOff')}
                confirm={t('app.products.switchOffConfirm')}
                question={t('app.products.switchOffQuestion', { name })}
                onConfirm={send(false)}
              />
            ) : (
              <Button onClick={send(true)}>{t('app.products.switchOn')}</Button>
            )}
            <DeleteProduct
              name={name}
              onDelete={() => unwrap(app.DELETE('/v1/products/{product_id}', path))}
              onDeleted={changed}
            />
          </Actions>
        )}
        {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
      </Foot>
    </ProductCard>
  );
}

/** Under a product's text: its state, then its buttons. */
const Foot = styled('div')({
  display: 'grid',
  justifyItems: 'start',
  gap: 12,
  '& > .MuiAlert-root': { justifySelf: 'stretch' },
});

/**
 * "Delete the product's data": a dialog saying what goes, its button enabled once the product's name is typed. A
 * refusal stands in the dialog, which stays open.
 */
function DeleteProduct(props: { name: string; onDelete(): Promise<unknown>; onDeleted(): void }) {
  const { t, translator } = useI18n();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const remove = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      await props.onDelete();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
      return;
    } finally {
      setBusy(false);
    }
    setOpen(false);
    props.onDeleted();
  };
  return (
    <>
      <Button
        color="error"
        onClick={() => {
          setTyped('');
          setRefusal(null);
          setOpen(true);
        }}
      >
        {t('app.products.delete')}
      </Button>
      {open && (
        <Dialog title={t('app.products.deleteTitle', { name: props.name })} onClose={() => setOpen(false)}>
          <p>{t('app.products.deleteGoes')}</p>
          <Field
            name="name"
            label={t('app.products.typeName', { name: props.name })}
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(event) => setTyped(event.currentTarget.value)}
          />
          {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
          <Actions>
            <Button
              variant="contained"
              color="error"
              disabled={typed !== props.name || busy}
              onClick={() => void remove()}
            >
              {t('app.delete')}
            </Button>
            <Button onClick={() => setOpen(false)}>{t('app.cancel')}</Button>
          </Actions>
        </Dialog>
      )}
    </>
  );
}
