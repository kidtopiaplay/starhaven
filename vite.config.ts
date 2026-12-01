import { defineConfig } from 'vite';

// base: './' is load-bearing — the bundle must run unmodified under /g/starhaven/
// on the site as well as at the root in dev (design doc §12).
export default defineConfig({
  base: './',
  server: {
    port: 5175,
    host: true,
  },
  build: {
    target: 'es2020',
    // Three.js alone is ~600kB minified; the ~2 MiB total budget is the real gate.
    chunkSizeWarningLimit: 2000,
  },
});
