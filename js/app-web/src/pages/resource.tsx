/**
 * What a resource is, as its page (`/o/:org/r/:resource`, M8 spec §6.2), the permalink its QR code holds, and in a
 * dialog over the page it was pressed in (`?resource=<id>`, `ResourceInDialog`): its name and type, its
 * picture, description and fields, its handover state ("Out with Bob since …, due …", or "Overdue since …"), and for
 * each workspace that has it and the person may view, its next 14 days as a short agenda, busy blocks for what the
 * person may not see, and "Book", which opens that workspace's booking form over them with the resource picked, or
 * Leave's or Planning's own. A booking stands once, in its own workspace's agenda; one of a workspace without an agenda
 * here stands in each.
 *
 * The reads: the resource and its type; the workspaces whose tree has it; each one's timeline for the 14 days, keeping
 * this resource's rows and its place in the tree; the loans out now and the overdue ones (`GET /v1/bookings?resource_id=…`,
 * across workspaces, `overdue` windowless), whose `include=users` names who has them; and beside them all, the
 * names of what its fields keep by id.
 *
 * An item of Equipment & rooms (M10 spec §6.3) has Equipment's page instead (`ItemPage`), asked for only when the
 * organization has Equipment and its workspace is among those read here. Until it is known whose page it is, only its
 * name shows; while Equipment is asked about it, what the item is, which stays when the rest comes.
 */
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import {
  type ApiClient,
  type Booking,
  type DaysOf,
  daysOfType,
  type FieldDef,
  fieldValueText,
  type Problem,
  type Resource,
  type ResourceType,
  type User,
} from '@open-scheduler/core';
import { Fragment, type ReactNode, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { StatusLine } from '../admin/status-line';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useImages } from '../api/use-images';
import { useI18n } from '../i18n/provider';
import { equipmentWorkspaceOf, ItemPage, placeIn, useItem } from '../products/equipment/item-section';
import { productBookButton } from '../products/own-buttons';
import { useShell } from '../products/shell-data';
import { bookingChanged, useBookingChanged } from '../reads/booking-changed';
import { Facts } from '../reads/describe';
import { readFieldNames } from '../reads/field-names';
import { Rows } from '../reads/rows';
import { useBookingDialog } from '../routing/dialog-address';
import type { OwnAddress } from '../routing/hold-back';
import { useClients, useSession } from '../session/session';
import { DetailsDialog, useSectionHeading } from '../ui/details-dialog';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { LongText } from '../ui/long-text';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { whenOf, windowFromToday } from '../ui/when';
import { personOf, useVisitors } from '../visitors/people';
import { BookIn } from './new-booking';
import { NotFound } from './not-found';

export const AGENDA_DAYS = 14;
/** The most workspaces whose agenda the page reads; the rest are left out. */
export const WORKSPACES_SHOWN = 20;
const LOANS_PAGE = 200;

interface Entry {
  key: string;
  start: string;
  end: string;
  /** Whose days it has (`daysOfType`), or null: times, in the reader's zone. */
  days: DaysOf | null;
  /** The booking type's name, or null for a busy block. */
  what: string | null;
  /** The booking type's id, or null for a busy block or a private booking. */
  type: string | null;
  booking: string | null;
  /** The other workspace it is a booking of, where that's known. */
  elsewhere: string | null;
}

interface Agenda {
  id: string;
  name: string;
  /** Its time zone. */
  zone: string;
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
  const { name, time_zone: zone } = workspace;
  // Another workspace's types come without what says whose days they have: their bookings show times.
  const days = new Map(read.booking_types.map((type) => [type.id, daysOfType(type.granularity, zone)]));
  const entries: Entry[] = [
    ...[...read.bookings, ...read.others]
      .filter((booking) => touches(booking, resource))
      .map((booking) => ({
        key: `b:${booking.id}`,
        start: booking.start,
        end: booking.end,
        days: days.get(booking.booking_type_id) ?? null,
        what: types.get(booking.booking_type_id) ?? null,
        type: booking.booking_type_id,
        booking: booking.workspace_id === workspace.id ? booking.id : null,
        elsewhere: booking.workspace_id === workspace.id ? null : booking.workspace_id,
      })),
    ...read.private_bookings
      .filter((booking) => touches(booking, resource))
      .map((booking) => ({
        key: `p:${booking.id}`,
        start: booking.start,
        end: booking.end,
        days: null,
        what: null,
        type: null,
        booking: null,
        elsewhere: null,
      })),
    ...read.busy
      .filter((block) => block.resource_id === resource)
      .map((block, index) => ({
        key: `busy:${index}`,
        start: block.start,
        end: block.end,
        days: null,
        what: null,
        type: null,
        booking: null,
        elsewhere: null,
      })),
  ];
  entries.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  return { id: workspace.id, name, zone, canBook, path: placeIn(read.nodes, resource), entries };
}

/** The agendas with each booking only in its own workspace's, unless that one isn't here or couldn't be read. */
function listedOnce(agendas: readonly Agenda[]): Agenda[] {
  const read = new Set(agendas.filter((agenda) => !agenda.failed).map((agenda) => agenda.id));
  return agendas.map((agenda) => ({
    ...agenda,
    entries: agenda.entries.filter((entry) => entry.elsewhere === null || !read.has(entry.elsewhere)),
  }));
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

async function readResource(library: ApiClient, id: string, zone: string, signal: AbortSignal): Promise<ResourceRead> {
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
  const agendas = await Promise.all(
    workspaces.items.map((workspace) => {
      const canBook = actions[workspace.id]?.includes('book') ?? false;
      return agendaOf(library, workspace, canBook, id, window, signal).catch(
        (): Agenda => ({
          id: workspace.id,
          name: workspace.name,
          zone: workspace.time_zone,
          canBook,
          path: [],
          entries: [],
          failed: true,
        }),
      );
    }),
  );
  const overdue = late ? loanOut(late) : null;
  const out = current ? loanOut(current) : null;
  return {
    resource,
    type,
    agendas: listedOnce(agendas),
    out: overdue ? null : out,
    overdue,
    loansFailed: !current || !late,
  };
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

/**
 * Its description, as it was written, and under it its fields that have a value, but for pictures; null without any.
 * `folded`: a long description only begins, where what the page is for comes under it.
 */
function detailsOf(
  { resource, type }: ResourceRead,
  names: ReadonlyMap<string, string> | undefined,
  tag: string,
  folded: boolean,
): ReactNode {
  const rows = ((type?.field_defs ?? []) as FieldDef[])
    .filter((def) => def.type !== 'image')
    .map((def) => ({ def, text: fieldValueText(def, resource.fields?.[def.key], tag, names) }))
    .filter((row) => row.text !== '');
  const description = resource.description?.trim();
  if (!description && rows.length === 0) return null;
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 1.5, maxWidth: '46rem' }}>
      {description &&
        (folded ? (
          <LongText>{description}</LongText>
        ) : (
          <Typography sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{description}</Typography>
        ))}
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
  const { visitors } = useVisitors([props.overdue, props.out].flatMap((loan) => loan?.booking ?? []));
  const whose = ({ booking, who }: Loan) =>
    personOf(t, booking.booked_for, who, visitors.get(booking.id)) ?? t('app.history.someone');
  if (props.failed && !props.overdue) return <Notice kind="error">{t('app.resource.loansFailed')}</Notice>;
  if (props.overdue) {
    const { booking } = props.overdue;
    return (
      <Notice kind="warning" role="status">
        <MuiLink
          component={Link}
          {...details.link(booking.id)}
          sx={{ color: 'inherit', fontWeight: 600 }}
          underline="always"
        >
          {t('app.resource.overdue', { due: when.format(new Date(booking.end)), who: whose(props.overdue) })}
        </MuiLink>
      </Notice>
    );
  }
  if (props.out) {
    const { booking } = props.out;
    const since = booking.checked_out_at ?? booking.start;
    return (
      <Notice kind="info" role="status">
        <MuiLink component={Link} {...details.link(booking.id)} sx={{ color: 'inherit' }} underline="always">
          {t('app.resource.out', {
            who: whose(props.out),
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
function AgendaSection(props: {
  organization: string;
  resource: Resource;
  type: ResourceType | null;
  agenda: Agenda;
  title?: string;
}) {
  const { t, tag, zone } = useI18n();
  const { agenda } = props;
  const details = useBookingDialog();
  const [said, setSaid] = useState<string | null>(null);
  return (
    <AgendaPart className="resource-agenda">
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Typography variant={useSectionHeading()}>{props.title ?? agenda.name}</Typography>
        {agenda.canBook && props.title === undefined && (
          <Book
            organization={props.organization}
            resource={props.resource}
            type={props.type}
            agenda={agenda}
            onBooked={(now) => {
              setSaid(now);
              // What it has next is read again, here and on the page under a dialog.
              if (now !== null) bookingChanged(null);
            }}
          />
        )}
      </Box>
      <StatusLine>{said}</StatusLine>
      {agenda.failed ? (
        <Notice kind="error">{t('app.resource.agendaFailed')}</Notice>
      ) : agenda.entries.length === 0 ? (
        <Empty title={t('app.resource.free', { days: AGENDA_DAYS })} />
      ) : (
        <Rows>
          {agenda.entries.map((entry) => (
            <li key={entry.key}>
              <Box component="span" sx={{ flex: '0 1 22rem', fontVariantNumeric: 'tabular-nums' }}>
                {whenOf(entry.start, entry.end, { t, tag, zone }, entry.days)}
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

/** "Book" in one of its workspaces, over these details: in the form of the product it holds, else in its own. */
function Book(props: {
  organization: string;
  resource: Resource;
  type: ResourceType | null;
  agenda: Agenda;
  onBooked(said: string | null): void;
}) {
  const { organization, resource, type, agenda, onBooked } = props;
  const shown = useShell()?.shown.find((item) => item.workspace === agenda.id);
  const me = useSession().session?.user.id ?? '';
  const own = productBookButton(shown?.product.id ?? null, me, {
    organization,
    workspace: agenda.id,
    resource,
    type: type?.external_id ?? null,
    zone: agenda.zone,
    bookOthers: shown?.bookOthers ?? false,
    onBooked,
  });
  if (own !== undefined) return own;
  return <BookIn workspace={agenda.id} name={agenda.name} resource={resource.id} onBooked={onBooked} />;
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

export function ResourceInDialog(props: ResourceShown & { address: OwnAddress; onClose(): void; inPlace: boolean }) {
  const { t } = useI18n();
  return (
    <DetailsDialog
      title={props.title}
      address={props.address}
      onClose={props.onClose}
      maxWidth="md"
      inPlace={props.inPlace}
    >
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
  const state = useApi((signal) => readResource(library, id, zone, signal), [library, id, zone]);
  const shell = useShell();
  const equipment = equipmentWorkspaceOf(shell);
  const data = state.data;
  // Nothing waits for them: they come beside the rest.
  const { data: names } = useApi(
    async (signal) =>
      data &&
      readFieldNames(library, products, (data.type?.field_defs ?? []) as FieldDef[], data.resource.fields, signal),
    [library, products, data],
  );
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
  const details = data ? detailsOf(data, names, tag, item.is === 'not') : null;
  const picture = data ? pictureOf(data.resource, data.type) : null;
  const handover = data && <Handover out={data.out} overdue={data.overdue} failed={data.loansFailed} />;
  const agendas =
    data &&
    others.map((agenda) => (
      <AgendaSection
        key={agenda.id}
        organization={organization}
        resource={data.resource}
        type={data.type}
        agenda={agenda}
      />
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
            {others.length > 0 ? agendas : <Empty title={t('app.resource.nowhere')} />}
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
                  resource={data.resource}
                  type={data.type}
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
