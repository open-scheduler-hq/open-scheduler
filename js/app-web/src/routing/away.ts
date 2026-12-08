/** Leaving the app for another site (a provider's sign-in page); an object, so a test can watch it. */
export const away = {
  go(url: string): void {
    window.location.assign(url);
  },
};
