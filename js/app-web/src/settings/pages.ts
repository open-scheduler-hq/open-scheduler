/**
 * The settings' pages, for the routes: their script comes when one is opened (routing/on-demand.tsx). The menu beside
 * them (layout.tsx) is part of the app itself.
 */
import { pagesOf } from '../routing/on-demand';

const settings = pagesOf(() => import('./area'));

export const NotificationsPage = settings((pages) => pages.NotificationsPage);
export const PanelPage = settings((pages) => pages.PanelPage);
export const PasswordPage = settings((pages) => pages.PasswordPage);
export const ProfilePage = settings((pages) => pages.ProfilePage);
export const SecondFactorPage = settings((pages) => pages.SecondFactorPage);
export const SessionsPage = settings((pages) => pages.SessionsPage);
export const SignInMethodsPage = settings((pages) => pages.SignInMethodsPage);
export const SubstitutesPage = settings((pages) => pages.SubstitutesPage);
export const TokensPage = settings((pages) => pages.TokensPage);
