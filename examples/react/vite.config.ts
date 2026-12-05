import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * The demo host (examples/fastapi: `just demo`). The app asks it through this server, at the app's own origin, so the
 * demo's session cookie comes along: `/scheduler` is the API, `/demo` the demo's sign-in.
 */
const target = process.env.OS_DEMO_URL ?? 'http://127.0.0.1:8000';
const proxy = { '/scheduler': { target }, '/demo': { target } };

export default defineConfig({
  plugins: [react()],
  server: { proxy },
  preview: { proxy },
  // Bryntum is most of the elements' chunk, which loads only once a component mounts.
  build: { chunkSizeWarningLimit: 4000 },
});
