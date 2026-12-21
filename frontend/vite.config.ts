import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // amazon-cognito-identity-js references Node's `global`, which browsers
  // don't define. The production bundle happens to guard it with
  // `typeof global` checks, but the dev server pre-bundles the library raw
  // and crashes with "global is not defined" before React mounts. Mapping
  // it to the standard globalThis fixes dev and is a no-op in production.
  define: {
    global: 'globalThis',
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
