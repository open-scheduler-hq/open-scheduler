// Light or dark before anything is drawn, so a dark page never starts with a white flash (M11 spec §4). A file, since
// the content security policy allows no inline script. The browser may keep it for an hour after an upgrade: it stays
// small and knows nothing of the app but where the choice is kept (`MODE_KEY` in src/theme/mode.ts).
{
  let scheme = null;
  try {
    scheme = localStorage.getItem('os-mode');
  } catch {
    // The browser refuses its storage: the system's.
  }
  if (scheme !== 'light' && scheme !== 'dark') {
    scheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-scheme', scheme);
}
