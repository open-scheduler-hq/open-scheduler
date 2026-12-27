/**
 * What a resource is, as its page (`/o/:org/r/:resource`, M8 spec §6.2), the permalink its QR code holds, and in a
 * dialog over the page it was pressed in (`?resource=<id>`, `ResourceInDialog`): its name and type, its
 * picture, description and fields, its handover state ("Out with Bob since …, due …", or "Overdue since …"), and for
 * each workspace that has it and the person may view, its next 14 days as a short agenda, busy blocks for what the
 * person may not see, and "Book", which opens that workspace's new-booking dialog with the resource picked (`?book=`).
 *
 * The reads: the resource and its type; the workspaces whose tree has it; each one's timeline for the 14 days, keeping
 * this resource's rows and its place in the tree; the loans out now and the overdue ones (`GET /v1/bookings?resource_id=…`,
 * across workspaces, `overdue` windowless), whose `include=users` names who has them; the names of what its fields
 * keep by id.
 *
 * An item of Equipment & rooms (M10 spec §6.3) has Equipment's page instead (`ItemPage`), asked for only when the
 * organization has Equipment and its workspace is among those read here. Until it is known whose page it is, only its
 * name shows; while Equipment is asked about it, what the item is, which stays when the rest comes.
 */
import EventAvailableOutlined from '@mui/icons-material/EventAvailableOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import {
  type ApiClient,
  type Booking,
  type FieldDef,
  fieldValueText,
  type Problem,
  type Resource,
  type ResourceType,
  type User,
} from '@open-scheduler/core';
import { Fragment, type ReactNode, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useImages } from '../api/use-images';
import { useI18n } from '../i18n/provider';
import { equipmentWorkspaceOf, ItemPage, placeIn, useItem } from '../products/equipment/item-section';
import { useShell } from '../products/shell-data';
import { bookingChanged, useBookingChanged } from '../reads/booking-changed';
import { Facts } from '../reads/describe';
import { readFieldNames } from '../reads/field-names';
import { dayZoneOf } from '../reads/names';
import { Rows } from '../reads/rows';
import { useBookingDialog } from '../routing/dialog-address';
import type { OwnAddress } from '../routing/hold-back';
import { type ClientsState, useClients } from '../session/session';
import { DetailsDialog, useSectionHeading } from '../ui/details-dialog';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { formatWhen, windowFromToday } from '../ui/when';
import { NotFound } from './not-found';

export const AGENDA_DAYS = 14;
/** The most workspaces whose agenda the page reads; the rest are left out. */
export const WORKSPACES_SHOWN = 20;
const LOANS_PAGE = 200;

interface Entry {
  key: string;
  start: string;
  end: string;
  /** The zone whose days it has (`dayZoneOf`), or null: the reader's. */
  dayZone: string | null;
  /** The booking type's name, or null for a busy block. */
  what: string | null;
  /** The booking type's id, or null for a busy block or a private booking. */
  type: string | null;
  booking: string | null;
}

interface Agenda {
  id: string;
  name: string;
  canBook: boolean;
  /** Where its tree has the resource: the groups above it, the top one first. */
  path: string[];
  entries: Entry[];
  /** Its bookings couldn't be read: the page says so, never that it's free. */
  failed?: boolean;
}

interface Loan {
  booking: Booking;
  who: string | null;
}

interface ResourceRead {
  resource: Resource;
  type: ResourceType | null;
  /** The names of what its fields keep by id (reads/field-names.ts). */
  names: ReadonlyMap<string, string>;
  agendas: Agenda[];
  out: Loan | null;
  overdue: Loan | null;
  /** The loans couldn't be read, so the page can't say whether it's out. */
  loansFailed: boolean;
}

function touches(item: { resources: readonly { resource_id: string }[] }, resource: string): boolean {
  return item.resources.some((allocation) => allocation.resource_id === resource);
}

async function agendaOf(
  library: ApiClient,
  workspace: { id: string; name: string; time_zone: string },
  canBook: boolean,
  resource: string,
  window: { from: string; to: string },
  signal: AbortSignal,
): Promise<Agenda> {
  const read = await unwrap(
    library.GET('/v1/workspaces/{workspace_id}/timeline', {
      params: { path: { workspace_id: workspace.id }, query: window },
      signal,
    }),
  );
  const types = new Map([...read.booking_types, ...read.other_booking_types].map((type) => [type.id, type.name]));
  // Another workspace's types come without it: their bookings show in the reader's zone.
  const grids = new Map(read.booking_types.map((type) => [type.id, type.granularity]));
  const entries: Entry[] = [
    ...[...read.bookings, ...read.others]
      .filter((booking) => touches(booking, resource))
      .map((booking) => ({
        key: `b:${booking.id}`,
        start: booking.start,
        end: booking.end,
        dayZone: dayZoneOf(grids.get(booking.booking_type_id), workspace.time_zone),
        what: types.get(booking.booking_type_id) ?? null,
        type: booking.booking_type_id,
        booking: booking.workspace_id === workspace.id ? booking.id : null,
      })),
    ...read.private_bookings
      .filter((booking) => touches(booking, resource))
      .map((booking) => ({
        key: `p:${booking.id}`,
        start: booking.start,
        end: booking.end,
        dayZone: null,
        what: null,
        type: null,
        booking: null,
      })),
    ...read.busy
      .filter((block) => block.resource_id === resource)
      .map((block, index) => ({
        key: `busy:${index}`,
        start: block.start,
        end: block.end,
        dayZone: null,
        what: null,
        type: null,
        booking: null,
      })),
  ];
  entries.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  return { id: workspace.id, name: workspace.name, canBook, path: placeIn(read.nodes, resource), entries };
}

/** The first loan of the list that's out (checked out, not returned), with who has it. */
function loanOut(page: { items: Booking[]; users?: User[] | null }): Loan | null {
  const found = page.items.find((booking) => booking.checked_out_at && !booking.returned_at);
  if (!found) return null;
  // Whose loan it is, as on the desk's page: whoever checked it out may be the desk.
  const person = found.booked_for ?? found.created_by;
  const who = page.users?.find((user) => user.id === person)?.display_name ?? null;
  return { booking: found, who };
}

async function readResource(
  { library, products }: Pick<ClientsState, 'library' | 'products'>,
  id: string,
  zone: string,
  signal: AbortSignal,
): Promise<ResourceRead> {
  const resource = await unwrap(
    library.GET('/v1/resources/{resource_id}', { params: { path: { resource_id: id } }, signal }),
  );
  const window = windowFromToday(zone, AGENDA_DAYS);
  const now = new Date().toISOString();
  const [type, workspaces, current, late] = await Promise.all([
    unwrap(
      library.GET('/v1/resource-types/{resource_type_id}', {
        params: { path: { resource_type_id: resource.resource_type_id } },
        signal,
      }),
    ).catch(() => null),
    // `include=actions`, else the list has no `actions`, and no workspace offers "Book".
    unwrap(
      library.GET('/v1/workspaces', {
        params: { query: { resource_id: id, include: 'actions', limit: WORKSPACES_SHOWN } },
        signal,
      }),
    ),
    unwrap(
      library.GET('/v1/bookings', {
        params: { query: { resource_id: id, from: now, to: window.to, include: 'users', limit: LOANS_PAGE } },
        signal,
      }),
    ).catch(() => null),
    unwrap(
      library.GET('/v1/bookings', {
        params: { query: { resource_id: id, overdue: true, include: 'users', limit: LOANS_PAGE } },
        signal,
      }),
    ).catch(() => null),
  ]);
  const actions = (workspaces as { actions?: Record<string, readonly string[]> }).actions ?? {};
  const named = readFieldNames(library, products, (type?.field_defs ?? []) as FieldDef[], resource.fields, signal);
  const agendas = await Promise.all(
    workspaces.items.map((workspace) =>
      agendaOf(library, workspace, actions[workspace.id]?.includes('book') ?? false, id, window, signal).catch(
        () =>
          ({
            id: workspace.id,
            name: workspace.name,
            canBook: actions[workspace.id]?.includes('book') ?? false,
            path: [],
            entries: [],
            failed: true,
          }) satisfies Agenda,
      ),
    ),
  );
  const overdue = late ? loanOut(late) : null;
  const out = current ? loanOut(current) : null;
  const names = await named;
  return { resource, type, names, agendas, out: overdue ? null : out, overdue, loansFailed: !current || !late };
}

/** `agenda` without the bookings of the booking type `hidden`. */
function without(agenda: Agenda, hidden: string): Agenda {
  return { ...agenda, entries: agenda.entries.filter((entry) => entry.type !== hidden) };
}

/** The file id of the resource's first `image` field that has one. */
function pictureOf(resource: Resource, type: ResourceType | null): string | null {
  for (const def of (type?.field_defs ?? []) as FieldDef[]) {
    const value = resource.fields?.[def.key];
    if (def.type === 'image' && typeof value === 'string' && value !== '') return value;
  }
  return null;
}

const PictureFrame = styled('img')({
  maxWidth: 'min(20rem, 100%)',
  maxHeight: '16rem',
  objectFit: 'contain',
  border: '1px solid var(--mui-palette-divider)',
  borderRadius: 10,
});

function Picture(props: { library: ApiClient; file: string; name: string }) {
  const picture = useImages(props.library);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void picture(props.file).then((found) => {
      if (live) setUrl(found);
    });
    return () => {
      live = false;
    };
  }, [picture, props.file]);
  if (!url) return null;
  return <PictureFrame src={url} alt={props.name} />;
}

/** Its description, as it was written, and under it its fields that have a value, but for pictures; null without any. */
function detailsOf({ resource, type, names }: ResourceRead, tag: string): ReactNode {
  const rows = ((type?.field_defs ?? []) as FieldDef[])
    .filter((def) => def.type !== 'image')
    .map((def) => ({ def, text: fieldValueText(def, resource.fields?.[def.key], tag, names) }))
    .filter((row) => row.text !== '');
  const description = resource.description?.trim();
  if (!description && rows.length === 0) return null;
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 1.5, maxWidth: '46rem' }}>
      {description && <Typography sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{description}</Typography>}
      {rows.length > 0 && (
        <Facts>
          {rows.map(({ def, text }) => (
            <Fragment key={def.key}>
              <dt>{def.label || def.key}</dt>
              <dd>{text}</dd>
            </Fragment>
          ))}
        </Facts>
      )}
    </Box>
  );
}

/** Who has it now and until when, or since when it's overdue; nothing when it's in its place. */
function Handover(props: { out: Loan | null; overdue: Loan | null; failed: boolean }) {
  const { t, tag, zone } = useI18n();
  const details = useBookingDialog();
  const when = new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' });
  const someone = t('app.history.someone');
  if (props.failed && !props.overdue) return <Notice kind="error">{t('app.resource.loansFailed')}</Notice>;
  if (props.overdue) {
    const { booking, who } = props.overdue;
    return (
      <Notice kind="warning" role="status">
        <MuiLink
          component={Link}
          {...details.link(booking.id)}
          sx={{ color: 'inherit', fontWeight: 600 }}
          underline="always"
        >
          {t('app.resource.overdue', { due: when.format(new Date(booking.end)), who: who ?? someone })}
        </MuiLink>
      </Notice>
    );
  }
  if (props.out) {
    const { booking, who } = props.out;
    const since = booking.checked_out_at ?? booking.start;
    return (
      <Notice kind="info" role="status">
        <MuiLink component={Link} {...details.link(booking.id)} sx={{ color: 'inherit' }} underline="always">
          {t('app.resource.out', {
            who: who ?? someone,
            since: when.format(new Date(since)),
            due: when.format(new Date(booking.end)),
          })}
        </MuiLink>
      </Notice>
    );
  }
  return null;
}

/** `title`: what it is called where a product shows it, which books the resource itself; else the workspace's name. */
function AgendaSection(props: { organization: string; resource: string; agenda: Agenda; title?: string }) {
  const { t, tag, zone } = useI18n();
  const { agenda, organization, resource } = props;
  const details = useBookingDialog();
  const base = `/o/${encodeURIComponent(organization)}`;
  return (
    <AgendaPart className="resource-agenda">
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Typography variant={useSectionHeading()}>{props.title ?? agenda.name}</Typography>
        {agenda.canBook && props.title === undefined && (
          <Button
            component={Link}
            to={`${base}/w/${encodeURIComponent(agenda.id)}?${new URLSearchParams({ book: resource })}`}
            aria-label={t('app.resource.bookIn', { workspace: agenda.name })}
            variant="contained"
            color="primary"
            startIcon={<EventAvailableOutlined />}
          >
            {t('app.resource.book')}
          </Button>
        )}
      </Box>
      {agenda.failed ? (
        <Notice kind="error">{t('app.resource.agendaFailed')}</Notice>
      ) : agenda.entries.length === 0 ? (
        <Empty title={t('app.resource.free', { days: AGENDA_DAYS })} />
      ) : (
        <Rows>
          {agenda.entries.map((entry) => (
            <li key={entry.key}>
              <Box component="span" sx={{ flex: '0 1 22rem', fontVariantNumeric: 'tabular-nums' }}>
                {formatWhen(entry.start, entry.end, tag, zone, entry.dayZone)}
              </Box>
              {entry.booking ? (
                <MuiLink component={Link} {...details.link(entry.booking)}>
                  {entry.what ?? t('app.resource.busy')}
                </MuiLink>
              ) : (
                <Box component="span" sx={entry.what === null ? { color: 'text.secondary' } : {}}>
                  {entry.what ?? t('app.resource.busy')}
                </Box>
              )}
            </li>
          ))}
        </Rows>
      )}
    </AgendaPart>
  );
}

const AgendaPart = styled('section')({ display: 'grid', gap: 12, marginBlock: 28 });

/** A line about the resource as it is now, on a row of its own. */
const Line = styled('div')({ marginBlock: 16, '&:empty': { display: 'none' } });

/** Its picture beside its description and fields, under each other on a phone. */
const Summary = styled(Card)({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-start',
  gap: 24,
  padding: 20,
});

/** What the two frames show: the page a QR code opens, and the dialog over another page (`pages/details-over.tsx`). */
export interface ResourceShown {
  title: string;
  /** What kind of thing it is, where nothing in `content` says so. */
  kind: string | undefined;
  /** There is no such thing. */
  gone: boolean;
  read: { loading: boolean; problem: Problem | null; reload(): void };
  content: ReactNode;
}

export function ResourcePermalinkPage() {
  const { org = '', resource: id = '' } = useParams();
  // Another resource's page is another page: nothing of the last one shows on it.
  return (
    <ResourceDetails
      key={`${org}/${id}`}
      organization={org}
      id={id}
      frame={({ title, kind, gone, read, content }) =>
        gone ? (
          <NotFound />
        ) : (
          <Page title={title} subtitle={kind}>
            <Loaded {...read}>{content}</Loaded>
          </Page>
        )
      }
    />
  );
}

export function ResourceInDialog(props: ResourceShown & { address: OwnAddress; onClose(): void }) {
  const { t } = useI18n();
  return (
    <DetailsDialog title={props.title} address={props.address} onClose={props.onClose} maxWidth="md">
      {props.gone ? (
        <p>{t('app.resource.gone')}</p>
      ) : (
        <>
          {props.kind && (
            <Typography variant="body2" sx={{ mb: 2, color: 'text.secondary' }}>
              {props.kind}
            </Typography>
          )}
          <Loaded {...props.read}>{props.content}</Loaded>
        </>
      )}
    </DetailsDialog>
  );
}

export function ResourceDetails(props: { organization: string; id: string; frame(shown: ResourceShown): ReactNode }) {
  const { t, tag, zone } = useI18n();
  const { organization, id } = props;
  const { library, products } = useClients();
  const state = useApi(
    (signal) => readResource({ library, products }, id, zone, signal),
    [library, products, id, zone],
  );
  const shell = useShell();
  const equipment = equipmentWorkspaceOf(shell);
  const data = state.data;
  const own = data?.agendas.find((agenda) => agenda.id === equipment);
  const item = useItem(own?.id ?? null, id);
  // Told by a booking's details, or by what is done here, which the page under a dialog hears too.
  useBookingChanged(() => {
    if (item.is === 'item') item.reload();
    state.reload();
  });
  // Whose page it is, nobody knows before the organization's products are read.
  const asking = equipment === null && shell !== null && shell.loading && !shell.settled;
  const others = data?.agendas.filter((agenda) => item.is === 'not' || agenda !== own) ?? [];
  const details = data ? detailsOf(data, tag) : null;
  const picture = data ? pictureOf(data.resource, data.type) : null;
  const handover = data && <Handover out={data.out} overdue={data.overdue} failed={data.loansFailed} />;
  const agendas = others.map((agenda) => (
    <AgendaSection key={agenda.id} organization={organization} resource={id} agenda={agenda} />
  ));
  return props.frame({
    title: data?.resource.name ?? t('app.resource.title'),
    kind: !asking && item.is === 'not' ? data?.type?.name : undefined,
    gone: state.problem?.status === 404 || state.problem?.status === 422,
    // A read again (after a booking of it) keeps what is shown.
    read: { loading: asking || (state.loading && !data), problem: data ? null : state.problem, reload: state.reload },
    content: (
      <>
        {data && item.is === 'not' && (
          <>
            {(picture || details) && (
              <Summary>
                {picture && <Picture library={library} file={picture} name={data.resource.name} />}
                {details && <Box sx={{ flex: '1 1 14rem', minWidth: 0 }}>{details}</Box>}
              </Summary>
            )}
            <Line>{handover}</Line>
            <Line>{item.failed && <Notice kind="error">{t('app.equipment.item.failed')}</Notice>}</Line>
            {agendas.length > 0 ? agendas : <Empty title={t('app.resource.nowhere')} />}
          </>
        )}
        {data && own && item.is !== 'not' && (
          <>
            <ItemPage
              workspace={own.id}
              resource={data.resource}
              category={data.type?.name ?? null}
              picture={picture}
              path={own.path}
              details={details}
              item={item}
              canBook={own.canBook}
              handover={handover}
              agenda={(hidden) => (
                <AgendaSection
                  organization={organization}
                  resource={id}
                  agenda={hidden ? without(own, hidden) : own}
                  title={t('app.equipment.item.agenda', { days: AGENDA_DAYS })}
                />
              )}
              onChanged={() => bookingChanged(null)}
            />
            {item.is === 'item' && agendas}
          </>
        )}
      </>
    ),
  });
}
