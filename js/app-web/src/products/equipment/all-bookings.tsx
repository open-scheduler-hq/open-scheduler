/**
 * All bookings (M10 spec §6.3), for desk staff and admins: the timeline with a row for every item, of every category,
 * under the sites and groups of the catalogue's tree. A time drawn on a row is booked.
 *
 * - A retired item (§3.15) and one of an archived category still have the bookings made before: they have their rows,
 *   which say so, and a time drawn there is refused with a sentence. The server leaves a retired one out of a period
 *   after its last day with no booking of it, then or in the days read around. An item in no place of the tree has no
 *   row.
 * - The category and the search (a part of a name or a place, as in Find & book) narrow the rows. The address keeps
 *   both, the view and the day (`?category=&q=&view=&date=`); without them: every item, on Equipment's today, by the day.
 * - The page's bar has the day, the week and the month. Export CSV and Subscribe stand beside the title
 *   (plan-actions.ts): the file has the bookings of the items and the period shown; the feed, those of the items shown,
 *   or, while nothing narrows them, all of Equipment's, of items added later too.
 * - Drawing opens Equipment's booking dialog for the item, where the desk says for whom, the times rounded to its
 *   category's step in Equipment's zone; a double click is an hour. In a month an hour is a pixel or two: the days are
 *   what was drawn, and the times are picked in the dialog, from the first hour the item is free that day, or over
 *   several days from the first one's opening to the last one's closing. Find & book is the way in without drawing.
 * - A booking opens its details over the page, with one click, a tap or Enter, whoever's it is: there the desk hands it
 *   over and takes it back. An item's name opens the item's.
 */
import Button from '@mui/material/Button';
import type { Booking, BookingAction } from '@open-scheduler/core';
import { Timeline } from '@open-scheduler/react';
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { formatDay } from '../../admin/numbers';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { usePlugins } from '../../plugins/load';
import { useBookingChanged } from '../../reads/booking-changed';
import { useBookingDialog, usePageQuery, useResourceDialog, withChosen } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { Empty } from '../../ui/empty';
import { SelectField } from '../../ui/field';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Page } from '../../ui/page';
import { At, Plan } from '../../ui/plan-page';
import type { BuiltinPageProps } from '../builtin';
import { onlyFirstClick } from '../parts/from-bar';
import { localOf } from '../times';
import { BookDialog, InEquipmentZone, type SeriesMade } from './book';
import { Booked } from './booked';
import { type EquipmentData, linkedDay, useEquipment } from './data';
import { MAX_NAME, NameField } from './name-field';
import { daysOf, hourOf } from './open-times';
import { itemsFeed, MOST_ITEMS, type PlanFeed, usePlanActions } from './plan-actions';
import { PlanBar, Said } from './plan-bar';
import { PlanButtons } from './plan-buttons';
import { itemNames } from './plan-names';
import { drawnTimes, followed, type Moved, periodRange } from './plan-times';
import { type PlanElement, usePlanView, WEEK_DAYS } from './plan-view';
import { type EquipmentItem, type EquipmentTree, useEquipmentTree } from './tree';
import { catalogueHref } from './view';

const VIEWS = ['day', 'week', 'month'] as const;

/** The items of `tree` that have a place in it, in its order: those the core can have a row for. */
const placedItems = (tree: EquipmentTree) => [...tree.items.values()].filter((item) => item.node !== null);

/** The last day that `[…, end)` takes a part of, in `zone`. */
const lastDayOf = (end: string, zone: string) => localOf(new Date(Date.parse(end) - 1).toISOString(), zone).day;

export function AllBookingsPage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  return (
    <Page plan title={props.title}>
      <Loaded loading={equipment.loading && !equipment.data} problem={equipment.problem} reload={equipment.reload}>
        {equipment.data && (
          <InEquipmentZone zone={equipment.data.zone}>
            <ItemsRead {...props} data={equipment.data} />
          </InEquipmentZone>
        )}
      </Loaded>
    </Page>
  );
}

function ItemsRead(props: BuiltinPageProps & { data: EquipmentData }) {
  const { t } = useI18n();
  const { data } = props;
  const tree = useEquipmentTree(props.workspace, data);
  const today = useWorkspaceToday(data.zone) ?? localOf(new Date().toISOString(), data.zone).day;
  const items = useMemo(() => (tree.data ? placedItems(tree.data) : []), [tree.data]);
  return (
    <Loaded loading={tree.loading && !tree.data} problem={tree.problem} reload={tree.reload}>
      {tree.data &&
        (items.length === 0 ? (
          <Empty
            title={t('app.equipment.all.none')}
            action={
              data.can.admin && (
                <Button component={Link} to={catalogueHref(props.organization)} variant="contained" color="primary">
                  {t('app.equipment.plan.addInCatalogue')}
                </Button>
              )
            }
          />
        ) : (
          <AllBookings {...props} items={items} today={today} />
        ))}
    </Loaded>
  );
}

type Drawn = CustomEvent<{ resources: string[]; start: Date; end: Date }>;
type Opened = CustomEvent<{ booking: Booking; allowed: readonly BookingAction[] }>;

interface Asked {
  item: EquipmentItem;
  start: string;
  end: string;
  editTimes: boolean;
}

function AllBookings(props: BuiltinPageProps & { data: EquipmentData; items: EquipmentItem[]; today: string }) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const { registry } = usePlugins(props.organization);
  const { data, items, today } = props;
  const [search, write] = usePageQuery();
  // An archived category is there to pick while an item is in it.
  const categories = data.allCategories.filter(
    ({ archived, id }) => !archived || items.some((item) => item.categoryId === id),
  );
  const category = categories.find((item) => item.id === search.get('category'));
  const name = (search.get('q') ?? '').slice(0, MAX_NAME).trim();
  const view = VIEWS.find((item) => item === search.get('view')) ?? 'day';
  const date = linkedDay(`?${search.toString()}`) ?? today;
  const [booking, setBooking] = useState<Asked | null>(null);
  const [done, setDone] = useState<{ booking: Booking; name: string; series: SeriesMade | undefined } | null>(null);
  const timeline = useRef<PlanElement>(null);

  const go = (next: Readonly<Record<string, string | undefined>>) => write((now) => withChosen(now, next));
  const needle = name.toLowerCase();
  const found = items.filter(
    (item) =>
      (!category || item.categoryId === category.id) &&
      (!needle || [item.name, ...item.path].some((text) => text.toLowerCase().includes(needle))),
  );
  const ids = found.map((item) => item.id);
  const reload = () => {
    timeline.current?.reload?.().catch(() => undefined);
  };
  useBookingChanged(reload);
  const details = useBookingDialog();
  const itemDetails = useResourceDialog();

  const opening = useRef(false);
  /** The days from `first` to `last` are what was drawn in a month: the dialog opens once their times are found. */
  const openDays = async (item: EquipmentItem, step: number, first: string, last: string) => {
    if (opening.current) return;
    opening.current = true;
    const kind = data.allCategories.find(({ id }) => id === item.categoryId);
    const calendar = item.calendarId ?? kind?.calendarId ?? null;
    const asked = { workspace: props.workspace, id: item.id, bookingType: kind?.bookingType, step, calendar };
    const proposed = await (first === last
      ? hourOf(library, asked, data.zone, first)
      : daysOf(library, asked, data.zone, first, last));
    opening.current = false;
    setBooking({ item, ...proposed, editTimes: true });
  };
  const drawn = (event: Drawn) => {
    event.preventDefault();
    const { resources, start, end } = event.detail;
    const item = items.find(({ id }) => id === resources[0]);
    if (!item) return;
    const kind = data.allCategories.find(({ id }) => id === item.categoryId);
    const step = kind?.minuteStep ?? 1;
    const times = drawnTimes(start, end, data.zone, step);
    const [first, last] = [localOf(times.start, data.zone).day, lastDayOf(times.end, data.zone)];
    const until = item.activeUntil;
    // Find & book doesn't offer them either, though the server would book a retired one (§3.15).
    const refused = kind?.archived
      ? t('app.equipment.all.archivedDrawn', { name: item.name, category: kind.name })
      : until !== null && until < last
        ? t('app.equipment.all.retiredDrawn', { name: item.name, date: formatDay(until, tag) })
        : null;
    setRefusal(refused);
    if (refused) return;
    if (view === 'month') void openDays(item, step, first, last);
    else setBooking({ item, ...times, editTimes: false });
  };
  const clicked = (event: Opened) => {
    onlyFirstClick();
    details.open(event.detail.booking.id);
  };
  const opened = (event: Opened) => {
    event.preventDefault();
    details.open(event.detail.booking.id);
  };
  const viewChanged = (event: CustomEvent<Moved>) => {
    const next = followed({ view, date }, event.detail, VIEWS, data.zone);
    if (next) go({ ...next });
  };

  const names = useMemo(() => {
    const archived = new Set(data.allCategories.flatMap((item) => (item.archived ? [item.id] : [])));
    const notes = items.flatMap((item): [string, string][] => {
      if (item.activeUntil !== null && item.activeUntil < today) return [[item.id, t('app.equipment.all.retired')]];
      return archived.has(item.categoryId) ? [[item.id, t('app.equipment.all.archived')]] : [];
    });
    const capacities = new Map(items.map((item) => [item.id, item.capacity]));
    return itemNames(t, capacities, data.maintenanceType, new Map(notes));
  }, [t, items, data, today]);
  const narrowed = [category?.name, name].filter(Boolean).join(' · ');
  const feed: PlanFeed = narrowed
    ? {
        name: narrowed,
        intro: t('app.equipment.all.feedShown'),
        items: ids,
        everyones: true,
        ...(ids.length > MOST_ITEMS
          ? { impossible: t('app.equipment.all.feedTooMany', { count: ids.length, max: MOST_ITEMS }) }
          : {}),
      }
    : itemsFeed(t, props.title);
  const actions = usePlanActions(registry, names, 'timeline', {
    feed,
    items: ids,
    range: periodRange(view, date, tag, data.zone),
  });
  const plan = usePlanView({
    workspace: props.workspace,
    zone: data.zone,
    registry: actions.registry,
    view,
    date,
  });
  const { refusal, setRefusal } = plan;

  return (
    <>
      <At place="tools">
        <SelectField
          name="category"
          label={t('app.equipment.find.category')}
          value={category?.id ?? ''}
          options={[
            { value: '', label: t('app.equipment.find.allCategories') },
            ...categories.map((item) => ({
              value: item.id,
              label: item.archived ? t('app.equipment.settings.archivedCategory', { name: item.name }) : item.name,
            })),
          ]}
          onChange={(value) => go({ category: value })}
        />
        <NameField value={name} onChange={(value) => go({ q: value })} />
      </At>
      <At place="actions">{found.length > 0 && <PlanButtons buttons={actions.buttons} />}</At>
      <Said>
        {done && <Booked booking={done.booking} name={done.name} series={done.series} />}
        {refusal && <Notice kind="error">{refusal}</Notice>}
      </Said>
      {found.length === 0 ? (
        // Naming no resource would show them all.
        <Empty
          title={t('app.equipment.find.none')}
          action={
            <Button onClick={() => go({ category: undefined, q: undefined })}>{t('app.equipment.find.clear')}</Button>
          }
        />
      ) : (
        <Plan
          sx={view === 'week' ? WEEK_DAYS : {}}
          bar={
            <PlanBar
              views={VIEWS}
              view={view}
              date={date}
              today={today}
              hint={t('app.equipment.all.hint')}
              onGo={(next) => go({ ...next })}
            />
          }
        >
          <Timeline
            ref={timeline}
            {...plan.common}
            utilization="none"
            resources={ids}
            openResources
            onOpenResource={(event) => itemDetails.open(event.detail.resource)}
            onNewBooking={drawn}
            onOpenBooking={opened}
            onBookingClick={clicked}
            onViewChange={viewChanged}
          />
        </Plan>
      )}
      {booking && (
        <BookDialog
          data={data}
          item={{ ...booking.item, category: booking.item.categoryId }}
          start={booking.start}
          end={booking.end}
          amount={1}
          editTimes={booking.editTimes}
          onBooked={(made, series) => {
            setDone({ booking: made, name: booking.item.name, series });
            setBooking(null);
            setRefusal(null);
            reload();
          }}
          onRefused={reload}
          onClose={() => setBooking(null)}
        />
      )}
    </>
  );
}
