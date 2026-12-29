/**
 * An organization's pages that belong to no product, for the routes: their script comes when one is opened
 * (routing/on-demand.tsx), or ahead of that (products/ahead.ts). The list of the workspaces is part of the app itself: it
 * is the first page of an organization without products.
 */
import { areaOf } from '../routing/area';
import { pagesOf } from '../routing/on-demand';
import type { WorkspacePageProps } from './workspace';

/** Their script; the details over a page are in it too (details-over.tsx). */
export const PAGES = areaOf(() => import('./shared'));

const pages = pagesOf(PAGES);
const wide = pagesOf(PAGES, { wide: true });

export const ApprovalsPage = pages((all) => all.ApprovalsPage);
export const BookingPage = pages((all) => all.BookingPage);
export const FindResourcePage = pages((all) => all.FindResourcePage);
export const InboxPage = pages((all) => all.InboxPage);
export const MyBookingsPage = pages((all) => all.MyBookingsPage);
export const ResourcePermalinkPage = pages((all) => all.ResourcePermalinkPage);
export const SeriesPage = pages((all) => all.SeriesPage);
export const WorkspacePage = wide<WorkspacePageProps>((all) => all.WorkspacePage);
