import { defineConfig } from 'vitest/config';

// The simulation under src/sim/ imports no rendering library, so the tests that
// matter need no DOM (design doc §12: sim is pure, rendering is a client).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
