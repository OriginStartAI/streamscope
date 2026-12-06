import { defineConfig } from 'vite';

export default defineConfig({
  base: '/streamscope/',
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
