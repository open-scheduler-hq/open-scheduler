/**
 * Admin → Products (`/o/<org>/admin/products`, M10 spec §2.3, §8.2): each product the installation offers, with its
 * description and whether the organization has it. "Add" runs the product's wizard and opens the product; an added
 * one is switched off (its pages hide from everyone, its data stays) and on again, or its data deleted after its
 * name is typed. Below, "Try it with sample data".
 */
import type { Problem } from '@open-scheduler/core';
import { useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { ProductStateOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { keyOrText } from '../plugins/load';
import { productBase } from '../products/addresses';
import { SamplePanel } from '../products/sample-panel';
import { useShell } from '../products/shell-data';
import { ProductWizard } from '../products/wizard';
import { useClients } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Dialog } from '../ui/dialog';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';

export function AdminProductsPage() {
  const { t } = useI18n();
  const { app } = useClients();
  const { org = '' } = useParams();
  const listed = useApi((signal) => unwrap(app.GET('/v1/products', { signal })), [app, org]);
  const products = listed.data ?? [];
  return (
    <Page title={t('app.products.title')}>
      <p>{t('app.products.text')}</p>
      <Loaded loading={listed.loading} problem={listed.problem} reload={listed.reload}>
        {products.length === 0 ? (
          <p>{t('app.products.none')}</p>
        ) : (
          <ul className="cards product-cards">
            {products.map((product) => (
              <ProductCard key={product.id} organization={org} product={product} changed={listed.reload} />
            ))}
          </ul>
        )}
      </Loaded>
      <SamplePanel />
    </Page>
  );
}

function ProductCard(props: { organization: string; product: ProductStateOut; changed(): void }) {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const shell = useShell();
  const navigate = useNavigate();
  const { product, organization } = props;
  const [adding, setAdding] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const name = keyOrText(t, product.name);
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
  return (
    <li className="card">
      <h2>{name}</h2>
      <p>{keyOrText(t, product.description)}</p>
      <p className="product-status">{status}</p>
      {!product.added && !adding && (
        <button type="button" className="button primary" onClick={() => setAdding(true)}>
          {t('app.products.add')}
        </button>
      )}
      {!product.added && adding && (
        <ProductWizard
          product={product}
          onAdded={() => {
            changed();
            navigate(productBase(organization, product.id));
          }}
        />
      )}
      {product.added && (
        <div className="form-actions">
          {product.enabled && <Link to={productBase(organization, product.id)}>{t('app.products.open')}</Link>}
          {product.enabled ? (
            <ConfirmButton
              label={t('app.products.switchOff')}
              confirm={t('app.products.switchOffConfirm')}
              question={t('app.products.switchOffQuestion', { name })}
              onConfirm={() =>
                void run(() => unwrap(app.PATCH('/v1/products/{product_id}', { ...path, body: { enabled: false } })))
              }
            />
          ) : (
            <button
              type="button"
              className="button"
              onClick={() =>
                void run(() => unwrap(app.PATCH('/v1/products/{product_id}', { ...path, body: { enabled: true } })))
              }
            >
              {t('app.products.switchOn')}
            </button>
          )}
          <DeleteProduct
            name={name}
            onDelete={() => run(() => unwrap(app.DELETE('/v1/products/{product_id}', path)))}
          />
        </div>
      )}
      {refusal && (
        <p className="notice problem" role="alert">
          {translator.formatProblem(refusal)}
        </p>
      )}
    </li>
  );
}

/** "Delete the product's data": a dialog saying what goes, its button enabled once the product's name is typed. */
function DeleteProduct(props: { name: string; onDelete(): Promise<void> }) {
  const { t } = useI18n();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    await props.onDelete();
    setBusy(false);
    setOpen(false);
  };
  return (
    <>
      <button
        type="button"
        className="button danger"
        onClick={() => {
          setTyped('');
          setOpen(true);
        }}
      >
        {t('app.products.delete')}
      </button>
      {open && (
        <Dialog title={t('app.products.deleteTitle', { name: props.name })} onClose={() => setOpen(false)}>
          <p>{t('app.products.deleteGoes')}</p>
          <div className="field">
            <label htmlFor={`${id}-name`}>{t('app.products.typeName', { name: props.name })}</label>
            <input
              id={`${id}-name`}
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(event) => setTyped(event.currentTarget.value)}
            />
          </div>
          <div className="form-actions">
            <button
              type="button"
              className="button danger"
              disabled={typed !== props.name || busy}
              onClick={() => void remove()}
            >
              {t('app.delete')}
            </button>
            <button type="button" className="button" onClick={() => setOpen(false)}>
              {t('app.cancel')}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
