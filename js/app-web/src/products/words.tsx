/**
 * The products' words (M10 spec §9): what the elements and the library say of bookings, types and resources, said as a
 * product says it. A product's texts are the app's, under `app.<product>.words.<code>`, each for the code it replaces.
 *
 * - `productWords`: the replaced codes with a product's texts.
 * - `productRegistry`: a registry for the elements a product's page shows, with its words over the base's texts.
 * - `ProductWords`: the words of the product a workspace belongs to (§2.4), for pages every product shares: under it the
 *   texts say what the product says; the engine's words for a workspace of the organization's own. Times stay in the
 *   viewer's zone: a page that shows a product's times (a booking's page) gives its zone to `WordsProvider` with
 *   `productWords` instead (§6.3).
 * - `productChangeButton`: a product's own "Change", on the page its bookings share with every other.
 * - `productBookButton`: a product's own "Book", in the details its resources share with every other.
 */
import type { Booking, BookingAction, Messages, Registry, Resource } from '@open-scheduler/core';
import type { ComponentType, ReactNode } from 'react';
import { stillThere } from '../admin/zoned';
import { useI18n, WordsProvider } from '../i18n/provider';
import { type Language, textsIn } from '../i18n/texts';
import { changeable, EquipmentChangeButton } from './equipment/change';
import { LeaveBookButton } from './leave/book';
import { LeaveChangeButton } from './leave/change';
import { fitsForm } from './leave/request';
import { PlanningBookButton, plannable } from './planning/book';
import { useShell } from './shell-data';

const LANGUAGES = ['en', 'de'] as const;

/** Where each product's words are, by product id. */
const PREFIXES: Readonly<Record<string, string>> = {
  'products.leave': 'app.leave.words.',
  'products.equipment': 'app.equipment.words.',
  'products.planning': 'app.planning.words.',
};

const NONE: Messages = {};
/** Each product's words, picked once from a language's texts. */
const picked = new Map<string, { from: Messages; words: Messages }>();

/**
 * The codes `product` replaces, with its texts; the same object each time; none for a product without words, nor for a
 * language whose texts aren't here (i18n/texts.ts): nothing is shown in it then.
 */
export function productWords(product: string, language: Language): Messages {
  const prefix = PREFIXES[product];
  if (prefix === undefined) return NONE;
  const from = textsIn(language);
  const key = `${prefix}${language}`;
  const found = picked.get(key);
  if (found?.from === from) return found.words;
  const words = Object.fromEntries(
    Object.entries(from)
      .filter(([code]) => code.startsWith(prefix))
      .map(([code, text]) => [code.slice(prefix.length), text]),
  );
  picked.set(key, { from, words });
  return words;
}

const forks = new Map<string, WeakMap<Registry, Registry>>();

/**
 * `base` with `product`'s words after its own texts, for the elements a product's page shows: everything else, also
 * what is added later, is `base`'s. One per product and `base`, so an element doesn't start over with each render.
 */
export function productRegistry(product: string, base: Registry): Registry {
  let made = forks.get(product);
  if (!made) {
    made = new WeakMap();
    forks.set(product, made);
  }
  const found = made.get(base);
  if (found) return found;
  // Read each time: a language's texts may come later than the page (the person changes theirs).
  const words = () =>
    LANGUAGES.map((locale) => ({
      id: `${PREFIXES[product] ?? product}${locale}`,
      plugin: 'app',
      locale,
      entries: productWords(product, locale),
    }));
  const fork: Registry = {
    use: (plugin) => base.use(plugin),
    add: (point, contribution) => base.add(point, contribution),
    list(point, active) {
      const listed = base.list(point, active);
      return point === 'messages' ? [...listed, ...(words() as unknown as typeof listed)] : listed;
    },
    subscribe: (callback) => base.subscribe(callback),
    attempt: (contribution, run) => base.attempt(contribution, run),
  };
  made.set(base, fork);
  return fork;
}

/** The app's own components under it speak as `product` does. */
export function InProductWords(props: { product: string; children: ReactNode }) {
  const { language } = useI18n();
  return <WordsProvider messages={productWords(props.product, language)}>{props.children}</WordsProvider>;
}

/** The product `workspace` belongs to, among those the person sees; null for none. */
export function useProductOf(workspace: string | undefined): string | null {
  return useShell()?.shown.find((item) => item.workspace === workspace)?.product.id ?? null;
}

export function ProductWords(props: { workspace: string | undefined; children: ReactNode }) {
  const { language } = useI18n();
  const product = useProductOf(props.workspace);
  return <WordsProvider messages={product ? productWords(product, language) : NONE}>{props.children}</WordsProvider>;
}

/** What a product's change button is given on a booking's page. */
export interface ChangeButtonProps {
  organization: string;
  booking: Booking;
  /** A resource's name. */
  nameOf(resource: string): string | null;
  /** The booking as it's saved, and what the page says of it. */
  onChanged(booking: Booking, said: string): void;
  /** Somebody else changed the booking meanwhile. */
  onStale(): void;
}

/** A product's button that changes a booking in the product's own form. */
interface ProductChange {
  /** Whether the form can show all of `booking`; `zone`: the product's. */
  fits(booking: Booking, zone: string): boolean;
  Button: ComponentType<ChangeButtonProps>;
}

/** Each product's, by product id. Asked as a page is drawn: the products' own files import this one. */
function changeOf(product: string): ProductChange | null {
  switch (product) {
    case 'products.leave':
      return { fits: fitsForm, Button: LeaveChangeButton };
    case 'products.equipment':
      return { fits: changeable, Button: EquipmentChangeButton };
    default:
      return null;
  }
}

/** The change button of `product`; null where the server doesn't allow it, or no form of the product's fits. */
export function productChangeButton(
  product: string | null,
  allowed: readonly BookingAction[] | null,
  zone: string,
  props: ChangeButtonProps,
): ReactNode {
  const change = product === null ? null : changeOf(product);
  if (!change || !allowed?.includes('update') || !change.fits(props.booking, zone)) return null;
  return <change.Button {...props} />;
}

/** What a product's book button is given in a resource's details. */
export interface BookButtonProps {
  organization: string;
  workspace: string;
  resource: Resource;
  /** The external id of its resource type: a product knows its own by it. */
  type: string | null;
  /** The workspace's zone. */
  zone: string;
  /** Whether the reader may book there for others. */
  bookOthers: boolean;
  /** It is booked, and what the details say of it; null: they say nothing any more, as another is asked for. */
  onBooked(said: string | null): void;
}

/** A product's button that books in the product's own form, where the workspace's own would say nothing of its rules. */
interface ProductBook {
  /** Whether the reader books it for others only: Planning's planners do. Else also for themself. */
  othersOnly: boolean;
  /** Whether it still takes bookings; by default until its last day, that day included. */
  takes?(props: BookButtonProps): boolean;
  Button: ComponentType<BookButtonProps>;
}

/** Each product's, by product id, as `changeOf`. */
function bookOf(product: string): ProductBook | null {
  switch (product) {
    case 'products.leave':
      return { othersOnly: false, Button: LeaveBookButton };
    case 'products.planning':
      return { othersOnly: true, takes: plannable, Button: PlanningBookButton };
    default:
      return null;
  }
}

/**
 * The book button of `product` for the reader `me`: null where it isn't for them or the person has left (a hint, the
 * server decides), undefined for a product that has none of its own.
 */
export function productBookButton(product: string | null, me: string, props: BookButtonProps): ReactNode | undefined {
  const book = product === null ? null : bookOf(product);
  if (!book) return undefined;
  const { resource, zone, bookOthers } = props;
  const theirs = bookOthers || (!book.othersOnly && resource.user_id === me);
  const takes = book.takes?.(props) ?? stillThere(resource.active_until, zone);
  return theirs && takes ? <book.Button {...props} /> : null;
}
