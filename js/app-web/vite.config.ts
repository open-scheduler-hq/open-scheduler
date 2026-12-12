import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * The web app (M7 part F). `vite build` writes into the app package, which serves it (`web/static.py`); `vite` (the
 * development server, `just app`) proxies `/api` to the backend without changing the origin, so the session cookie,
 * the CSRF check and the origin check all see one site.
 */
const backend = process.env.OS_APP_URL ?? 'http://127.0.0.1:8080';

/**
 * The build bundles Bryntum, React and the rest of its dependencies, so their licenses travel with it: the repository's
 * `LICENSE` and `THIRD_PARTY_NOTICES.md` (`scripts/third_party_notices.py`) are copied into the build's top folder.
 */
function legalFiles(): Plugin {
  return {
    name: 'open-scheduler:legal-files',
    apply: 'build',
    generateBundle() {
      for (const fileName of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(new URL(`../../${fileName}`, import.meta.url)) });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), legalFiles()],
  build: {
    outDir: '../../python/open-scheduler-app/src/open_scheduler_app/web_dist',
    emptyOutDir: true,
    // Bryntum is most of the views' chunk, which loads only once a workspace opens.
    chunkSizeWarningLimit: 4000,
  },
  server: {
    // `localhost`, the backend's public URL in `just app`: a page opened at 127.0.0.1 would be another origin.
    host: 'localhost',
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: backend, changeOrigin: false } },
  },
});
