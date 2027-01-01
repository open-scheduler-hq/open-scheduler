/**
 * The navigation's icons (M11 spec §4). A product's declaration names one for each of its pages, by the names in
 * docs/developers/products.md; the organization's own pages and the built-in products have theirs here too.
 */
import AccountTreeOutlined from '@mui/icons-material/AccountTreeOutlined';
import AdminPanelSettingsOutlined from '@mui/icons-material/AdminPanelSettingsOutlined';
import AppsOutlined from '@mui/icons-material/AppsOutlined';
import BadgeOutlined from '@mui/icons-material/BadgeOutlined';
import BeachAccessOutlined from '@mui/icons-material/BeachAccessOutlined';
import CalendarMonthOutlined from '@mui/icons-material/CalendarMonthOutlined';
import CircleOutlined from '@mui/icons-material/CircleOutlined';
import EventAvailableOutlined from '@mui/icons-material/EventAvailableOutlined';
import FactCheckOutlined from '@mui/icons-material/FactCheckOutlined';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import GridViewOutlined from '@mui/icons-material/GridViewOutlined';
import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import HandymanOutlined from '@mui/icons-material/HandymanOutlined';
import InsightsOutlined from '@mui/icons-material/InsightsOutlined';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import MeetingRoomOutlined from '@mui/icons-material/MeetingRoomOutlined';
import PersonOutlined from '@mui/icons-material/PersonOutlined';
import PlaceOutlined from '@mui/icons-material/PlaceOutlined';
import SearchOutlined from '@mui/icons-material/SearchOutlined';
import TuneOutlined from '@mui/icons-material/TuneOutlined';
import ViewTimelineOutlined from '@mui/icons-material/ViewTimelineOutlined';
import WorkspacesOutlined from '@mui/icons-material/WorkspacesOutlined';
import SvgIcon, { type SvgIconProps } from '@mui/material/SvgIcon';
import type { ComponentType } from 'react';
import type { ShownProduct } from '../products/shell-data';

/** A map, not an object: a plugin may name its icon "constructor". */
const ICONS = new Map<string, ComponentType<SvgIconProps>>([
  // For any product's pages.
  ['badge', BadgeOutlined],
  ['box', Inventory2Outlined],
  ['calendar', CalendarMonthOutlined],
  ['chart', InsightsOutlined],
  ['check', FactCheckOutlined],
  ['door', MeetingRoomOutlined],
  ['folder', FolderOutlined],
  ['gear', TuneOutlined],
  ['grid', GridViewOutlined],
  ['home', EventAvailableOutlined],
  ['search', SearchOutlined],
  ['timeline', ViewTimelineOutlined],
  ['user', PersonOutlined],
  // The organization's own pages.
  ['people', GroupsOutlined],
  ['locations', PlaceOutlined],
  ['products', AppsOutlined],
  ['advanced', HandymanOutlined],
  ['admin', AdminPanelSettingsOutlined],
  ['workspace', WorkspacesOutlined],
  // The built-in products themselves.
  ['products.leave', BeachAccessOutlined],
  ['products.equipment', Inventory2Outlined],
  ['products.planning', ViewTimelineOutlined],
  ['products.gantt', AccountTreeOutlined],
]);

/** The icon called `name`, or a neutral one: a plugin may name one the app doesn't know. */
export function NavIcon({ name, ...icon }: { name: string } & SvgIconProps) {
  const Icon = ICONS.get(name) ?? CircleOutlined;
  return <Icon aria-hidden="true" {...icon} />;
}

/** A window with a sidebar, for the button that collapses and expands ours; as thick as Material's outlined icons. */
export function SidebarIcon(props: SvgIconProps) {
  return (
    <SvgIcon {...props}>
      <path
        fillRule="evenodd"
        d="M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3m4 2v12h8a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1zM6 6a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h2V6z"
      />
    </SvgIcon>
  );
}

/** The name of a product's own icon: a plugin's product has its first page's. */
export function productIcon({ product }: ShownProduct): string {
  if (ICONS.has(product.id)) return product.id;
  return product.pages.find((page) => page.id === product.home)?.icon ?? '';
}

/** The app's mark: two bars of a timeline, in the theme's accent. */
export function Mark({ size = 26 }: { size?: number }) {
  const bar = 'var(--mui-palette-primary-contrastText)';
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="8" fill="var(--mui-palette-primary-main)" />
      <rect x="6" y="9" width="14" height="5" rx="2.5" fill={bar} />
      <rect x="12" y="18" width="14" height="5" rx="2.5" fill={bar} opacity=".72" />
    </svg>
  );
}
