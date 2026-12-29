/**
 * Booking links (M10 spec §6.5), for Equipment's admins: the address where people without an account book an item or a
 * category's items, with its QR code and its limits. One dialog for both (`BookingLinkDialog`), opened from an item's
 * page, from the Catalogue's actions and from the list in Settings (`BookingLinksSection`). Its form makes the link and
 * then shows its address; it changes the limits, switches the link off, gives it a new address and deletes it.
 *
 * An approver decides on what a link brings, whatever the category's own bookings need, unless the admin takes that
 * away: where the category needs approval, or no email confirms who asks, nobody can.
 */
import ChevronRightOutlined from '@mui/icons-material/ChevronRightOutlined';
import DownloadOutlined from '@mui/icons-material/DownloadOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { saveDownload } from '@open-scheduler/elements/plugins';
import { useState } from 'react';
import { Link as RouterLink } from 'react-router';
import { useFocusLater } from '../../admin/list';
import { isLoopback } from '../../admin/qr-sheet';
import { formProblem } from '../../admin/refusal';
import { problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { type ApiState, useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { Rows } from '../../reads/rows';
import { useQueryDialog } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { DayField } from '../../ui/day-field';
import { Empty } from '../../ui/empty';
import { CheckboxField, Field } from '../../ui/field';
import { FormDialog, useDialogDone } from '../../ui/form-dialog';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { CopyField } from '../../ui/shown-once';
import { Tag } from '../../ui/tag';
import { Section, useStatus } from '../parts/section';
import type { EquipmentData } from './data';

type Link = components['schemas']['BookingLinkOut'];
type Links = components['schemas']['BookingLinks'];
type Limits = Pick<
  components['schemas']['BookingLinkIn'],
  'needs_approval' | 'max_minutes' | 'max_days_ahead' | 'last_day' | 'privacy_url'
>;

/** What a link leads to. */
export interface LinkTarget {
  kind: Link['kind'];
  /** The item's id, or the category's (its resource type's). */
  id: string;
  name: string;
}

export function useBookingLinks(): ApiState<Links> {
  const { products } = useClients();
  return useApi((signal) => unwrap(products.GET('/v1/plugins/products/equipment/links', { signal })), [products]);
}

/** A target in an address: `item:<id>`, `category:<id>`. */
export const targetKey = (target: Pick<LinkTarget, 'kind' | 'id'>) => `${target.kind}:${target.id}`;

/** What an address names, when it is in the catalogue; else null. */
export function targetOf(
  key: string,
  data: EquipmentData,
  itemName: (id: string) => string | undefined,
): LinkTarget | null {
  const [kind, id = ''] = key.split(':');
  if (kind !== 'item' && kind !== 'category') return null;
  const name = kind === 'item' ? itemName(id) : data.allCategories.find((category) => category.id === id)?.name;
  return name === undefined ? null : { kind, id, name };
}

/** Why nobody can book through a link: its tag in the list, and the dialog's sentence. */
interface Shut {
  tag: string;
  tone?: 'warning';
  says: string | null;
}

/**
 * Every reason there is, in the order they are said. The list and the dialog both read them here, so that neither says
 * less than the other. A link switched off has no sentence: the dialog's own switch says it.
 */
function whyShut(link: Link): Shut[] {
  const { active, ended, closed } = link;
  const found: Shut[] = [];
  if (!active) found.push({ tag: 'app.equipment.links.off', says: null });
  if (ended) found.push({ tag: 'app.equipment.links.ended', says: `app.equipment.links.endedSince.${ended}` });
  if (closed) {
    const says = `app.equipment.links.closedSince.${closed}`;
    found.push({ tag: `app.equipment.links.closed.${closed}`, tone: 'warning', says });
  }
  if (link.qualification_required) {
    const says = 'app.equipment.links.qualificationSince';
    found.push({ tag: 'app.equipment.links.blocked', tone: 'warning', says });
  }
  return found;
}

const WHOLE = /^\d+$/;
const HOURS = /^\d+(?:[.,]\d{1,2})?$/;

/** The limits the form holds; an empty field is none. Throws its problems. */
function limitsOf(data: FormData, approvalFixed: boolean): Limits {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const problems: { path: string[]; code: string }[] = [];
  const hours = text('max_minutes');
  const minutes = HOURS.test(hours) ? Math.round(Number(hours.replace(',', '.')) * 60) : 0;
  if (hours !== '' && minutes < 1) problems.push({ path: ['max_minutes'], code: 'app.equipment.links.hoursWrong' });
  const days = text('max_days_ahead');
  if (days !== '' && (!WHOLE.test(days) || Number(days) < 1)) {
    problems.push({ path: ['max_days_ahead'], code: 'app.equipment.links.daysWrong' });
  }
  if (problems.length > 0) throw formProblem(problems);
  return {
    needs_approval: approvalFixed || data.get('needs_approval') === 'on',
    max_minutes: hours === '' ? null : minutes,
    max_days_ahead: days === '' ? null : Number(days),
    last_day: text('last_day') || null,
    privacy_url: text('privacy_url') || null,
  };
}

export function BookingLinkDialog(props: {
  target: LinkTarget;
  /** Whether the category's own bookings need approval; asked before there is a link that says so. */
  categoryApproval: boolean;
  onClose(): void;
  /** Something of it was changed: a list of links is read again. */
  onChanged?(): void;
}) {
  const { t, translator } = useI18n();
  const { products } = useClients();
  const { target } = props;
  const links = useBookingLinks();
  const [problem, setProblem] = useState<Problem | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // What an action answered, until the links are read again.
  const [answer, setAnswer] = useState<{ of: Links | undefined; link: Link } | null>(null);
  const read = links.data?.items.find((item) => item.kind === target.kind && item.target_id === target.id);
  const link = answer && answer.of === links.data ? answer.link : read;
  const emails = links.data?.email_ready ?? true;
  const fixed = link?.category_needs_approval || props.categoryApproval || !emails;

  const took = (next: Link, text: string) => {
    setAnswer({ of: links.data, link: next });
    setSaid(text);
    props.onChanged?.();
  };

  /** An action of the dialog's own: what is refused is said over the form. */
  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setSaid(null);
    try {
      await action();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setProblem(found.problem);
    } finally {
      setBusy(false);
    }
  }

  async function save(data: FormData): Promise<undefined | 'stay'> {
    const limits = limitsOf(data, fixed);
    setSaid(null);
    if (!link) {
      const made = await unwrap(
        products.POST('/v1/plugins/products/equipment/links', {
          body: { kind: target.kind, target_id: target.id, ...limits },
        }),
      );
      took(made, t('app.equipment.links.made'));
      return 'stay'; // open, with the address
    }
    await unwrap(
      products.PATCH('/v1/plugins/products/equipment/links/{link_id}', {
        params: { path: { link_id: link.id } },
        body: { ...limits, active: data.get('active') === 'on' },
      }),
    );
    props.onChanged?.();
    return undefined;
  }

  const reasons = link ? whyShut(link).flatMap(({ says }) => says ?? []) : [];
  const path = link ? { params: { path: { link_id: link.id } } } : null;
  return (
    <FormDialog
      title={t('app.equipment.links.of', { name: target.name })}
      submit={links.data?.offered === false ? null : t(link ? 'app.save' : 'app.equipment.links.make')}
      onClose={props.onClose}
      onSubmit={save}
      reading={{
        loading: links.loading && !links.data,
        problem: links.data ? null : links.problem,
        reload: links.reload,
      }}
      {...(links.data?.offered === false
        ? { instead: <Notice kind="info">{t('app.equipment.links.unsupported')}</Notice> }
        : {})}
      more={
        path && (
          <Delete
            busy={busy}
            onDelete={(done) =>
              void act(async () => {
                await unwrap(products.DELETE('/v1/plugins/products/equipment/links/{link_id}', path));
                props.onChanged?.();
                done();
              })
            }
          />
        )
      }
    >
      {problem && <Notice kind="error">{translator.formatProblem(problem)}</Notice>}
      <Box role="status" sx={{ '&:empty': { display: 'none' } }}>
        {said}
      </Box>
      {/* Over the address: on a small phone nothing under its code is seen. */}
      {reasons.map((says) => (
        <Notice key={says} kind="warning">
          {t(says)}
        </Notice>
      ))}
      {link ? (
        <Address
          key={link.url}
          link={link}
          made={answer?.link === link}
          busy={busy}
          onNew={() =>
            void act(async () => {
              const next = products.POST('/v1/plugins/products/equipment/links/{link_id}/new-address', {
                params: { path: { link_id: link.id } },
              });
              took(await unwrap(next), t('app.equipment.links.newMade'));
            })
          }
        />
      ) : (
        <Hint>{t(target.kind === 'item' ? 'app.equipment.links.introItem' : 'app.equipment.links.introCategory')}</Hint>
      )}
      <LimitFields key={link?.id ?? 'new'} link={link} fixed={fixed} emails={emails} />
    </FormDialog>
  );
}

function Delete(props: { busy: boolean; onDelete(done: () => void): void }) {
  const { t } = useI18n();
  const done = useDialogDone();
  return (
    <ConfirmButton
      label={t('app.equipment.links.delete')}
      question={t('app.equipment.links.deleteQuestion')}
      confirm={t('app.equipment.links.deleteYes')}
      disabled={props.busy}
      onConfirm={() => props.onDelete(done)}
    />
  );
}

function LimitFields(props: { link: Link | undefined; fixed: boolean; emails: boolean }) {
  const { t, tag } = useI18n();
  const { link, fixed, emails } = props;
  const [approval, setApproval] = useState(fixed || (link?.needs_approval ?? true));
  const hours = new Intl.NumberFormat(tag, { maximumFractionDigits: 2, useGrouping: false });
  const why = !emails ? 'noEmail' : fixed ? 'categorys' : approval ? 'admins' : 'none';
  return (
    <>
      {link && (
        <CheckboxField
          name="active"
          label={t('app.equipment.links.active')}
          hint={t('app.equipment.links.activeHint')}
          defaultChecked={link.active}
        />
      )}
      <CheckboxField
        name="needs_approval"
        label={t('app.equipment.links.approval')}
        hint={t(`app.equipment.links.approval.${why}`)}
        checked={fixed || approval}
        disabled={fixed}
        onChange={setApproval}
      />
      <Field
        name="max_minutes"
        label={t('app.equipment.links.longest')}
        hint={t('app.equipment.links.longestHint')}
        inputMode="decimal"
        defaultValue={link?.max_minutes ? hours.format(link.max_minutes / 60) : ''}
      />
      <Field
        name="max_days_ahead"
        label={t('app.equipment.links.ahead')}
        hint={t('app.equipment.links.aheadHint')}
        inputMode="numeric"
        defaultValue={link?.max_days_ahead ?? ''}
      />
      <DayField
        name="last_day"
        label={t('app.equipment.links.lastDay')}
        hint={t('app.equipment.links.lastDayHint')}
        defaultValue={link?.last_day ?? ''}
      />
      <Field
        name="privacy_url"
        type="url"
        label={t('app.equipment.links.privacy')}
        hint={t('app.equipment.links.privacyHint')}
        maxLength={500}
        defaultValue={link?.privacy_url ?? ''}
      />
    </>
  );
}

/** The link's address with "Copy", its QR code to save, and the way to a new address. */
function Address(props: {
  link: Link;
  /** Just now: the address takes the focus, ready to be copied. */
  made: boolean;
  busy: boolean;
  onNew(): void;
}) {
  const { t } = useI18n();
  const { url, name, waiting } = props.link;
  return (
    <Box sx={{ display: 'grid', gap: 1.5 }}>
      {url === null ? (
        <Notice kind="warning">{t('app.equipment.links.lost')}</Notice>
      ) : (
        <>
          <div>
            <CopyField label={t('app.equipment.links.address')} value={url} focus={props.made} />
          </div>
          {isLoopback(url) && <Notice kind="warning">{t('app.qr.loopback')}</Notice>}
          <AddressCode url={url} name={name} />
        </>
      )}
      {waiting > 0 && <Typography variant="body2">{t('app.equipment.links.waiting', { count: waiting })}</Typography>}
      <div>
        <ConfirmButton
          label={t('app.equipment.links.new')}
          question={t('app.equipment.links.newQuestion')}
          confirm={t('app.equipment.links.newYes')}
          disabled={props.busy}
          onConfirm={props.onNew}
        />
      </div>
    </Box>
  );
}

/** The address as a QR code. The app draws it from the address in a request's body: it stands in no address and log. */
function AddressCode(props: { url: string; name: string }) {
  const { t } = useI18n();
  const { app } = useClients();
  const { url, name } = props;
  const path = url.slice(url.indexOf('book#'));
  const code = useApi(
    async (signal) => {
      const drawn = await unwrap(app.POST('/v1/qr.svg', { body: { path }, parseAs: 'text', signal }));
      return drawn as unknown as string;
    },
    [app, path],
  );
  return (
    <Loaded loading={code.loading} problem={code.problem} reload={code.reload}>
      {code.data && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2 }}>
          <Box
            component="img"
            src={`data:image/svg+xml,${encodeURIComponent(code.data)}`}
            alt={t('app.equipment.links.code', { name })}
            sx={{ width: 144, height: 144, borderRadius: 1, backgroundColor: '#fff' }}
          />
          <Button
            size="small"
            startIcon={<DownloadOutlined />}
            onClick={() => {
              const file = new Blob([code.data ?? ''], { type: 'image/svg+xml' });
              saveDownload(file, `${name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, '-').slice(0, 80) || 'link'}.svg`);
            }}
          >
            {t('app.equipment.links.saveCode')}
          </Button>
        </Box>
      )}
    </Loaded>
  );
}

/** How a link stands, for the list: why nobody can book through it, and the requests that wait. */
function LinkTags(props: { link: Link }) {
  const { t } = useI18n();
  const { link } = props;
  return (
    <>
      {whyShut(link).map(({ tag, tone }) => (
        <Tag key={tag} tone={tone}>
          {t(tag)}
        </Tag>
      ))}
      {link.waiting > 0 && <Tag tone="primary">{t('app.equipment.links.waiting', { count: link.waiting })}</Tag>}
    </>
  );
}

/** Every booking link of the organization, in Settings. */
export function BookingLinksSection() {
  const { t } = useI18n();
  const status = useStatus();
  const later = useFocusLater();
  const links = useBookingLinks();
  const dialog = useQueryDialog('link');
  const items = links.data?.items ?? [];
  const keyOf = (link: Link) => targetKey({ kind: link.kind, id: link.target_id });
  const open = items.find((link) => keyOf(link) === dialog.value);
  return (
    <Section title={t('app.equipment.links.title')} status={status}>
      <Hint sx={{ mb: 1.5 }}>{t('app.equipment.links.hint')}</Hint>
      <Loaded {...links} kept={links.data !== undefined}>
        {links.data?.offered === false ? (
          <Notice kind="info">{t('app.equipment.links.unsupported')}</Notice>
        ) : items.length === 0 ? (
          <Empty title={t('app.equipment.links.none')} text={t('app.equipment.links.noneText')} />
        ) : (
          <Rows>
            {items.map((link) => (
              <Box component="li" key={link.id} sx={{ position: 'relative' }}>
                <Box sx={{ flex: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, minWidth: 0 }}>
                  {/* The whole row is its link's to press. */}
                  <MuiLink
                    component={RouterLink}
                    {...dialog.link(keyOf(link))}
                    sx={{
                      fontWeight: 600,
                      color: 'text.primary',
                      overflowWrap: 'anywhere',
                      '&::after': { content: '""', position: 'absolute', inset: 0 },
                    }}
                  >
                    {link.name}
                  </MuiLink>
                  <Typography variant="body2" component="span" sx={{ color: 'text.secondary' }}>
                    {t(link.kind === 'item' ? 'app.equipment.links.anItem' : 'app.equipment.links.aCategory')}
                  </Typography>
                  <LinkTags link={link} />
                </Box>
                <ChevronRightOutlined aria-hidden fontSize="small" sx={{ color: 'text.secondary' }} />
              </Box>
            ))}
          </Rows>
        )}
      </Loaded>
      {open && (
        <BookingLinkDialog
          key={dialog.value}
          target={{ kind: open.kind, id: open.target_id, name: open.name }}
          categoryApproval={open.category_needs_approval}
          onChanged={links.reload}
          onClose={() => {
            dialog.close();
            // A link that was deleted took its row, and the focus, along.
            later(() => {
              if (document.activeElement === document.body) status.line.current?.focus();
            });
          }}
        />
      )}
    </Section>
  );
}
