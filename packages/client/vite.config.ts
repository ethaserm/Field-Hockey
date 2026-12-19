import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths so the build works on GitHub Pages under /field-hockey/.
  base: './',
  server: { port: 5190 },
  build: { target: 'es2022', chunkSizeWarningLimit: 6000 },
});
