/**
 * What `ProductPage` gives a page the app ships (M10 spec §2.4): the product's workspace, and its title in the reader's
 * language.
 */
export interface BuiltinPageProps {
  organization: string;
  workspace: string;
  title: string;
}
