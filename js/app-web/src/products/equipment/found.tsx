/**
 * What Find & book found (M10 spec §6.3): a card for each item, by category, with what is free of it in the time asked
 * for, or the sentences a booking of it would be refused or warned with; and "Book".
 */
import CheckCircleOutlineRounded from '@mui/icons-material/CheckCircleOutlineRounded';
import VerifiedUserOutlined from '@mui/icons-material/VerifiedUserOutlined';
import WorkspacePremiumOutlined from '@mui/icons-material/WorkspacePremiumOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import MuiLink from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { type ReactNode, useId } from 'react';
import { Link } from 'react-router';
import type { components } from '../../api/products-schema';
import { useI18n } from '../../i18n/provider';
import { useResourceLink } from '../../reads/resource-link';
import { Empty } from '../../ui/empty';
import { Tag } from '../../ui/tag';
import { productBase } from '../addresses';
import type { EquipmentData } from './data';
import { IconLine, ItemPicture, PlaceLine, toneOf } from './parts';

export type FoundItem = components['schemas']['FoundItem'];

/** A rule's refusal of the person. */
export const REFUSED = 'booking.refused';

/** As many cards in a row as fit; on a phone one under the other. */
const Cards = styled('div')(({ theme }) => ({
  position: 'relative',
  display: 'grid',
  gap: 16,
  gridTemplateColumns: 'repeat(auto-fill, minmax(min(250px, 100%), 1fr))',
  [theme.breakpoints.down('sm')]: { gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 },
  [theme.breakpoints.up('xl')]: { gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))' },
}));

/** The cards' places while the list is read. */
export function Waiting() {
  const { t } = useI18n();
  return (
    <div aria-busy="true">
      <span className="visually-hidden">{t('app.loading')}</span>
      <Cards aria-hidden="true">
        {Array.from({ length: 8 }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: alike, and they never move
          <Card key={index}>
            <Skeleton variant="rectangular" height={148} />
            <Box sx={{ p: 2 }}>
              <Skeleton width="40%" />
              <Skeleton width="75%" height={28} />
              <Skeleton width="55%" />
            </Box>
          </Card>
        ))}
      </Cards>
    </div>
  );
}

export function FoundList(props: {
  data: EquipmentData;
  items: FoundItem[];
  organization: string;
  bookable(item: FoundItem): boolean;
  /**
   * Whether a filter beside the time is set, which `onClear` takes back. Without one, no items means there are none at
   * all: what isn't free then is listed too.
   */
  filtered: boolean;
  onClear(): void;
  onBook(item: FoundItem): void;
}) {
  const { t } = useI18n();
  const { data } = props;
  const groups: { category: string; items: FoundItem[] }[] = [];
  for (const item of props.items) {
    const last = groups.at(-1);
    if (last && last.category === item.category_id) last.items.push(item);
    else groups.push({ category: item.category_id, items: [item] });
  }
  const next = props.filtered ? (
    <Button onClick={props.onClear}>{t('app.equipment.find.clear')}</Button>
  ) : data.can.admin ? (
    <Button
      component={Link}
      to={`${productBase(props.organization, 'products.equipment')}/catalogue`}
      variant="contained"
      color="primary"
    >
      {t('app.equipment.find.toCatalogue')}
    </Button>
  ) : undefined;
  return (
    <section aria-label={t('app.equipment.find.items')}>
      {props.items.length === 0 && (
        <Empty
          title={t(props.filtered ? 'app.equipment.find.nothing' : 'app.equipment.find.noItems')}
          text={t(props.filtered ? 'app.equipment.find.none' : 'app.equipment.find.noItemsText')}
          action={next}
        />
      )}
      <Cards>
        {groups.map((group) => (
          <CategoryGroup
            // A category can come twice when a page ends in it: a run is known by its first item.
            key={group.items[0]?.resource_id}
            name={data.categories.find((item) => item.id === group.category)?.name ?? ''}
          >
            {group.items.map((item) => (
              <ItemCard
                key={item.resource_id}
                data={data}
                item={item}
                organization={props.organization}
                onBook={props.bookable(item) ? () => props.onBook(item) : null}
              />
            ))}
          </CategoryGroup>
        ))}
      </Cards>
    </section>
  );
}

/**
 * One category's items, a list of its own under a heading for who listens or jumps by headings: on the screen every
 * card says its category, and the categories follow each other in one grid.
 */
function CategoryGroup(props: { name: string; children: ReactNode }) {
  const id = useId();
  return (
    <>
      <h2 id={id} className="visually-hidden">
        {props.name}
      </h2>
      {/* The role in words: Safari takes a list without its markers for none. */}
      <Box component="ul" role="list" aria-labelledby={id} sx={{ display: 'contents', listStyle: 'none' }}>
        {props.children}
      </Box>
    </>
  );
}

/** What stands in the way of an item, in a word: the sentences are under it. */
type Hold = 'free' | 'qualification' | 'taken' | 'closed';

/** Someone or something has it then; any other issue is a rule's (too soon, closed, too long). */
const HELD: ReadonlySet<string> = new Set([
  'booking.conflict',
  'booking.over_capacity',
  'booking.overlap',
  'products.out_of_service_then',
  'products.not_back_yet',
]);

/** Whether a rule's refusal of it is for want of a qualification (§6.2). */
const isQualification = (item: FoundItem, issue: FoundItem['issues'][number]) =>
  item.qualification_required && issue.code === REFUSED;

function holdOf(item: FoundItem): Hold {
  if (item.issues.length === 0) return 'free';
  if (item.issues.every((issue) => isQualification(item, issue))) return 'qualification';
  // Asked for more of it than there is at all (`amount`), it isn't taken: it could never be booked like that.
  const held = item.issues.some((issue) => HELD.has(issue.code) && issue.params.amount === undefined);
  return held ? 'taken' : 'closed';
}

/** An item: its picture, name, category and place, what is free of it or why not, and "Book" (`onBook`). */
function ItemCard(props: {
  data: EquipmentData;
  item: FoundItem;
  organization: string;
  /** Null when it can't be booked then. */
  onBook: (() => void) | null;
}) {
  const { t } = useI18n();
  const { data, item } = props;
  const linkTo = useResourceLink(props.organization);
  const name = useId();
  const category = data.categories.find((found) => found.id === item.category_id);
  const hold = holdOf(item);
  return (
    <Card
      component="li"
      sx={{
        display: 'flex',
        flexDirection: { xs: 'row', sm: 'column' },
        transition: 'border-color 120ms',
        '&:hover': { borderColor: 'primary.main' },
      }}
    >
      <Box
        sx={{
          flex: 'none',
          width: { xs: 104, sm: 'auto' },
          height: { xs: 'auto', sm: 148 },
          position: 'relative',
          // On a phone as high as the text beside it, whatever the picture's own height.
          '& > *': { position: 'absolute', inset: 0 },
          opacity: hold === 'taken' || hold === 'closed' ? 0.6 : 1,
        }}
      >
        <ItemPicture
          file={item.image ?? null}
          name={item.name}
          category={category}
          tone={toneOf(data.allCategories, item.category_id)}
          iconSize={48}
        />
      </Box>
      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.5, p: { xs: 1.5, sm: 2 } }}>
        {/* The name is read out first, and stands under its category and state. */}
        <Box
          sx={{
            display: 'grid',
            gridTemplate: '"category state" auto "name name" auto "place place" auto / minmax(0, 1fr) auto',
            alignItems: 'center',
            columnGap: 1,
            rowGap: 0.5,
          }}
        >
          <MuiLink
            id={name}
            component={Link}
            {...linkTo(item.resource_id)}
            color="textPrimary"
            variant="subtitle1"
            sx={{ gridArea: 'name', fontWeight: 600, lineHeight: 1.3, overflowWrap: 'anywhere' }}
          >
            {item.name}
          </MuiLink>
          <Typography variant="caption" sx={{ gridArea: 'category', color: 'text.secondary' }}>
            {category?.name}
          </Typography>
          <Box sx={{ gridArea: 'place', '&:empty': { display: 'none' } }}>
            <PlaceLine path={item.path} />
          </Box>
          <Box sx={{ gridArea: 'state', display: 'flex' }}>
            <State item={item} hold={hold} />
          </Box>
        </Box>
        <Reasons item={item} forOthers={data.can.forOthers} approval={category?.approval === true} />
        {props.onBook && (
          <Box sx={{ mt: 'auto', pt: 1 }}>
            <Button
              variant="contained"
              color="primary"
              aria-describedby={name}
              onClick={props.onBook}
              sx={{ width: { xs: 'auto', sm: '100%' }, px: 3 }}
            >
              {t('app.equipment.find.book')}
            </Button>
          </Box>
        )}
      </Box>
    </Card>
  );
}

/** "Free", "2 of 5 free", "Qualification needed", "Taken" or "Not bookable then". */
function State(props: { item: FoundItem; hold: Hold }) {
  const { t } = useI18n();
  const { item, hold } = props;
  if (hold === 'free') {
    const label =
      item.capacity > 1
        ? t('app.equipment.find.someFree', { left: item.left, capacity: item.capacity })
        : t('app.equipment.find.free');
    return (
      <Tag tone="success" icon={<CheckCircleOutlineRounded />}>
        {label}
      </Tag>
    );
  }
  if (hold === 'qualification') {
    return (
      <Tag tone="warning" icon={<WorkspacePremiumOutlined />}>
        {t('app.equipment.find.needsQualification')}
      </Tag>
    );
  }
  return <Tag>{t(`app.equipment.find.${hold}`)}</Tag>;
}

/**
 * The sentences a booking of it then would draw, else whether it needs approval. A rule's refusal (`booking.refused`)
 * of an item that needs a qualification is the qualification's (§6.2), as `bookable` reads it too: it says what is
 * needed, to desk staff that they book it for someone who has it.
 */
function Reasons(props: { item: FoundItem; forOthers: boolean; approval: boolean }) {
  const { t } = useI18n();
  const { item } = props;
  if (item.issues.length === 0) {
    if (!props.approval) return null;
    return <IconLine icon={VerifiedUserOutlined}>{t('app.equipment.find.needsApproval')}</IconLine>;
  }
  return item.issues.map((issue, index) => (
    // Two issues can share a code (two bookings in the way).
    // biome-ignore lint/suspicious/noArrayIndexKey: the list is the server's, read anew as a whole.
    <Typography key={`${index}-${issue.code}`} variant="body2" sx={{ color: 'text.secondary' }}>
      {isQualification(item, issue)
        ? t(props.forOthers ? 'app.equipment.book.forNeeded' : 'app.equipment.item.needsQualification')
        : t(issue.code, issue.params)}
    </Typography>
  ));
}
