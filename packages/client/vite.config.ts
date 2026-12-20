import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths so the build works on GitHub Pages under /field-hockey/.
  base: './',
  server: { port: 5190 },
  // Older iPhones: Safari before 16.4 can't parse newer syntax such as class static blocks,
  // so compile down for iOS 14+.
  build: { target: ['es2020', 'safari14'], chunkSizeWarningLimit: 6000 },
});
