/**
 * What Equipment & rooms' pages draw alike (M11 spec): a category's icon and tint, an item's picture or, without one,
 * its category's icon on that tint, what an item is at the top of its page, a line with an icon before it, and how many
 * of an item, with one fewer and one more.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import BiotechOutlined from '@mui/icons-material/BiotechOutlined';
import DirectionsCarOutlined from '@mui/icons-material/DirectionsCarOutlined';
import HandymanOutlined from '@mui/icons-material/HandymanOutlined';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import LaptopOutlined from '@mui/icons-material/LaptopOutlined';
import MeetingRoomOutlined from '@mui/icons-material/MeetingRoomOutlined';
import PhotoCameraOutlined from '@mui/icons-material/PhotoCameraOutlined';
import PlaceOutlined from '@mui/icons-material/PlaceOutlined';
import RemoveRounded from '@mui/icons-material/RemoveRounded';
import ScienceOutlined from '@mui/icons-material/ScienceOutlined';
import VideocamOutlined from '@mui/icons-material/VideocamOutlined';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import OutlinedInput from '@mui/material/OutlinedInput';
import Skeleton from '@mui/material/Skeleton';
import type { SvgIconProps } from '@mui/material/SvgIcon';
import type { Theme } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { type ComponentType, type ReactNode, useEffect, useState } from 'react';
import { useImages } from '../../api/use-images';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { FieldShell, useFieldParts } from '../../ui/field-shell';
import type { EquipmentCategory, Preset } from './data';

type Icon = ComponentType<SvgIconProps>;

/** What a name says it is, in English and German. */
const NAMED: readonly [RegExp, Icon][] = [
  [/microscop|mikroskop/i, BiotechOutlined],
  [/camera|kamera|photo|foto/i, PhotoCameraOutlined],
  [/projector|projektor|beamer|video/i, VideocamOutlined],
  [/laptop|notebook|computer/i, LaptopOutlined],
  [/vehicle|\bcars?\b|\bvans?\b|fahrzeug|\bautos?\b/i, DirectionsCarOutlined],
  [/\brooms?\b|raum\b|räume\b/i, MeetingRoomOutlined],
];
const BY_PRESET: Readonly<Record<Preset, Icon>> = {
  instrument: ScienceOutlined,
  loan: HandymanOutlined,
  room: MeetingRoomOutlined,
};

const named = (text: string | undefined): Icon | undefined =>
  text ? NAMED.find(([pattern]) => pattern.test(text))?.[1] : undefined;

/** An item's or a category's icon: by its name when that says something, else by what its category started as. */
export function CategoryIcon(props: { category: EquipmentCategory | undefined; name?: string } & SvgIconProps) {
  const { category, name, ...icon } = props;
  const Found = named(name) ?? named(category?.name) ?? (category ? BY_PRESET[category.preset] : HandymanOutlined);
  return <Found {...icon} />;
}

export type Tone = 'primary' | 'warning' | 'success' | 'secondary';
const TONES: readonly Tone[] = ['primary', 'warning', 'success', 'secondary'];

/** A category's colour, the same wherever it shows: its place among all of them. */
export function toneOf(categories: readonly EquipmentCategory[], id: string): Tone {
  const place = categories.findIndex((item) => item.id === id);
  return TONES[Math.max(0, place) % TONES.length] ?? 'primary';
}

/** `percent` of a palette's colour over the paper: a tint for light and dark. */
export const tint = (tone: Tone, percent: number) => (theme: Theme) => {
  const { palette } = theme.vars ?? theme;
  return `color-mix(in srgb, ${palette[tone].main} ${percent}%, ${palette.background.paper})`;
};

const FILLED = { display: 'block', width: '100%', height: '100%' } as const;

/** An item's picture, as large as its place, decorative beside the name; until it's there, or without one, its icon. */
export function ItemPicture(props: {
  file: string | null;
  name: string;
  category: EquipmentCategory | undefined;
  tone: Tone;
  iconSize: number;
  /** Its category isn't known yet: grey in place of the icon. */
  waiting?: boolean;
}) {
  const { library } = useClients();
  const picture = useImages(library);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    if (props.file) {
      void picture(props.file).then((found) => {
        if (live) setUrl(found);
      });
    }
    return () => {
      live = false;
    };
  }, [picture, props.file]);
  if (url) return <Box component="img" src={url} alt="" sx={{ ...FILLED, objectFit: 'cover' }} />;
  if (props.waiting) return <Skeleton variant="rectangular" sx={FILLED} />;
  return (
    <Box
      aria-hidden="true"
      sx={{
        ...FILLED,
        display: 'grid',
        placeItems: 'center',
        color: `${props.tone}.main`,
        background: (theme) => `linear-gradient(135deg, ${tint(props.tone, 7)(theme)}, ${tint(props.tone, 20)(theme)})`,
      }}
    >
      <CategoryIcon category={props.category} name={props.name} sx={{ fontSize: props.iconSize, opacity: 0.8 }} />
    </Box>
  );
}

/** The small square before a row: the item's picture, or its icon on its category's tint. */
export function ItemTile(props: {
  file?: string | null;
  name: string;
  categories: readonly EquipmentCategory[];
  /** Its category's id. */
  category: string | undefined;
  /** How wide and high, in pixels (44). */
  size?: number;
}) {
  const size = props.size ?? 44;
  return (
    <Box sx={{ flex: 'none', width: size, height: size, borderRadius: 1, overflow: 'hidden' }}>
      <ItemPicture
        file={props.file ?? null}
        name={props.name}
        category={props.categories.find((item) => item.id === props.category)}
        tone={toneOf(props.categories, props.category ?? '')}
        iconSize={Math.round(size * 0.55)}
      />
    </Box>
  );
}

/**
 * What an item is, at the top of its page: its picture or its category's icon, and beside it its category, its place,
 * how many there are when more than one, and its description and fields (`children`). The picture's place is there
 * before Equipment's categories are read (`categories` undefined), so nothing moves when they are.
 */
export function ItemHead(props: {
  file: string | null;
  name: string;
  /** Its category's id, and its name when that is known without the categories. */
  category: string;
  categoryName: string | null;
  categories: readonly EquipmentCategory[] | undefined;
  path: readonly string[];
  capacity: number;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const { categories = [], category: id } = props;
  const category = categories.find((item) => item.id === id);
  return (
    <Card className="item-head" sx={{ display: 'flex', gap: { sm: 2.5 }, p: { sm: 2.5 } }}>
      <Box
        sx={{
          flex: 'none',
          position: 'relative',
          overflow: 'hidden',
          // On a phone it fills the card's side, as on Find & book's cards.
          width: { xs: 112, sm: 'min(13rem, 38%)' },
          minHeight: { xs: 112, sm: 0 },
          aspectRatio: { sm: '4 / 3' },
          alignSelf: { xs: 'stretch', sm: 'flex-start' },
          borderRadius: { sm: 1 },
          '& > *': { position: 'absolute', inset: 0 },
        }}
      >
        <ItemPicture
          file={props.file}
          name={props.name}
          category={category}
          tone={toneOf(categories, id)}
          iconSize={56}
          waiting={props.categories === undefined}
        />
      </Box>
      <Box
        sx={{
          flex: 1,
          minWidth: 0,
          alignSelf: 'center',
          display: 'grid',
          gap: 0.75,
          p: { xs: 1.5, sm: 0 },
        }}
      >
        <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
          {category?.name ?? props.categoryName}
        </Typography>
        <PlaceLine path={props.path} />
        {props.capacity > 1 && (
          <IconLine icon={Inventory2Outlined}>
            {t('app.equipment.book.amountHint', { capacity: props.capacity })}
          </IconLine>
        )}
        {props.children && <Box sx={{ mt: 1 }}>{props.children}</Box>}
      </Box>
    </Card>
  );
}

/** A quiet line of text with an icon before it. */
export function IconLine(props: { icon: Icon; children: ReactNode }) {
  const { icon: Shown } = props;
  return (
    <Typography
      variant="body2"
      component="div"
      sx={{ display: 'flex', gap: 0.5, minWidth: 0, color: 'text.secondary', overflowWrap: 'anywhere' }}
    >
      <Shown aria-hidden="true" sx={{ flex: 'none', fontSize: 16, mt: '2px' }} />
      <span>{props.children}</span>
    </Typography>
  );
}

/** Where an item stands: "Main site › Lab"; nothing for one without a place. */
export function PlaceLine(props: { path: readonly string[] }) {
  if (props.path.length === 0) return null;
  return <IconLine icon={PlaceOutlined}>{props.path.join(' › ')}</IconLine>;
}

/** How many of an item, a field of a `Form`: typed, or one fewer and one more by a press; at most `max`. */
export function CountField(props: {
  name: string;
  label: string;
  hint: string;
  max: number;
  value: string;
  onChange(value: string): void;
}) {
  const { t } = useI18n();
  const parts = useFieldParts(props.name, props.hint);
  const now = Number(props.value) || 0;
  // The buttons are the mouse's and the finger's: the keyboard has the arrows in the field itself.
  const step = (label: string, by: 1 | -1, off: boolean, StepIcon: Icon) => (
    <InputAdornment position={by < 0 ? 'start' : 'end'} sx={{ mx: 0 }}>
      <IconButton
        aria-label={label}
        tabIndex={-1}
        disabled={off}
        onClick={() => props.onChange(String(Math.min(props.max, Math.max(1, Math.trunc(now) + by))))}
      >
        <StepIcon fontSize="small" />
      </IconButton>
    </InputAdornment>
  );
  return (
    <FieldShell name={props.name} label={props.label} parts={parts}>
      <OutlinedInput
        id={parts.id}
        name={props.name}
        type="number"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        startAdornment={step(t('app.equipment.book.fewer'), -1, now <= 1, RemoveRounded)}
        endAdornment={step(t('app.equipment.book.more'), 1, now >= props.max, AddOutlined)}
        sx={{
          maxWidth: 240,
          px: 0,
          '& input': { textAlign: 'center', appearance: 'textfield' },
          // The browser's own small arrows would stand beside the buttons.
          '& input::-webkit-inner-spin-button, & input::-webkit-outer-spin-button': { appearance: 'none', m: 0 },
        }}
        slotProps={{
          input: {
            inputMode: 'numeric',
            min: 1,
            max: props.max,
            step: 1,
            'aria-invalid': parts.error ? true : undefined,
            'aria-describedby': parts.described,
          },
        }}
      />
    </FieldShell>
  );
}
