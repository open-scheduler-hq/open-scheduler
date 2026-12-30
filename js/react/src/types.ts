/**
 * The components' props (M5 spec §17): attributes in camelCase (text, numbers or booleans, written as text),
 * properties (objects), and `on<Name>` for each event the element sends, typed from the elements' event maps.
 */
import type {
  Filter,
  FormContext,
  FormDraft,
  GroupBy,
  HeaderSource,
  ListStatus,
  OsBalancesEventMap,
  OsBookingFormEventMap,
  OsListEventMap,
  OsTimelineEventMap,
  Registry,
  View,
} from '@open-scheduler/elements';
import type { CSSProperties } from 'react';

/** `booking-saved` → `BookingSaved`. */
type Pascal<S extends string> = S extends `${infer Head}-${infer Tail}`
  ? `${Capitalize<Head>}${Pascal<Tail>}`
  : Capitalize<S>;

/** `on<Name>` for each `os-<name>` event of the map: the `CustomEvent`, its `detail` typed. */
export type EventProps<M> = {
  [K in keyof M & string as K extends `os-${infer Name}` ? `on${Pascal<Name>}` : never]?: (
    event: CustomEvent<M[K]>,
  ) => void;
};

/** What goes on the element as React has it. */
export interface CommonProps {
  id?: string;
  className?: string;
  style?: CSSProperties;
}

/** An on/off attribute: `false`, `"false"` and `"off"` are off. */
export type Flag = boolean | 'true' | 'false' | 'on' | 'off';

export type Theme = 'light' | 'dark' | 'auto';

/** The attributes every view has. */
export interface ViewAttributes {
  apiBase?: string;
  workspace?: string;
  /** A BCP 47 tag: `de`, `en-GB`, `en-US`; `en-XA` wraps our texts to check a page's. */
  locale?: string;
  theme?: Theme;
  credentials?: RequestCredentials;
  timeZone?: string;
  live?: Flag;
  controls?: Flag;
}

/** The attributes of the views a booking is dragged on: the timeline and the calendar. */
export interface MoveAttributes {
  /** Whether a dragged booking, or one whose edge was pulled, moves only once the reader said yes; default: no. */
  confirmMoves?: Flag;
  /** Whether a booking can be deleted from the view, by its menu or a key; default: yes. */
  deletable?: Flag;
}

/** The properties every view has. */
export interface ViewProperties {
  registry?: Registry | null;
  getHeaders?: HeaderSource;
  filter?: Filter | null;
}

export type TimelineProps = CommonProps &
  ViewAttributes &
  MoveAttributes &
  ViewProperties &
  EventProps<OsTimelineEventMap> & {
    view?: View;
    date?: string;
    /** `percent` or `left`; a flag still means percent or off; `none`: no strip and no toggle in the toolbar. */
    utilization?: Flag | 'percent' | 'left' | 'none';
    /** The resources whose rows show: an array of ids, or comma-separated; none means all. */
    resources?: string | readonly string[];
    /** Those whose rows show only while something is booked in them in the days shown: ids, or comma-separated. */
    resourcesIfBooked?: string | readonly string[];
    /** Whether a resource's name can be pressed, which calls `onOpenResource`. */
    openResources?: Flag;
    groupBy?: GroupBy;
  };

export type BookingListProps = CommonProps &
  ViewAttributes &
  ViewProperties &
  EventProps<OsListEventMap> & {
    from?: string;
    to?: string;
    status?: ListStatus;
    mine?: Flag;
    /** Column ids the rows sort by, each ascending: an array, or comma-separated. */
    sort?: string | readonly string[];
  };

export type BookingFormProps = CommonProps &
  EventProps<OsBookingFormEventMap> & {
    apiBase?: string;
    workspace?: string;
    locale?: string;
    theme?: Theme;
    credentials?: RequestCredentials;
    timeZone?: string;
    booking?: string;
    series?: string;
    bookingType?: string;
    /** Resource ids: an array, or comma-separated. */
    resources?: string | readonly string[];
    start?: string;
    end?: string;
    registry?: Registry | null;
    getHeaders?: HeaderSource;
    draft?: FormDraft | null;
    context?: FormContext | null;
    readOnly?: boolean;
  };

/** `<os-balances>`: a person's quota balances and bridge days in one workspace. */
export type BalancesProps = CommonProps &
  EventProps<OsBalancesEventMap> & {
    apiBase?: string;
    workspace?: string;
    /** The person: the subject of the workspace's per-resource quotas and of the bridge days. */
    resource?: string;
    /** `YYYY-MM-DD`: the day whose period shows; default: today. */
    date?: string;
    locale?: string;
    theme?: Theme;
    credentials?: RequestCredentials;
    live?: Flag;
    bridgeDays?: Flag;
    /** The cards shown before "Show all"; default: 4. */
    limit?: number | string;
    registry?: Registry | null;
    getHeaders?: HeaderSource;
  };
