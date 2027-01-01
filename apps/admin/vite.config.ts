import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      // dist/.gitkeep keeps `//go:embed all:dist` compilable in a fresh clone
      // before the first frontend build. Vite empties dist at build start.
      name: 'preserve-embed-placeholder',
      apply: 'build',
      closeBundle() {
        const dist = fileURLToPath(new URL('./dist', import.meta.url));
        const placeholder = fileURLToPath(new URL('./dist/.gitkeep', import.meta.url));
        mkdirSync(dist, { recursive: true });
        if (!existsSync(placeholder)) writeFileSync(placeholder, '\n');
      },
    },
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/healthz': 'http://127.0.0.1:8080',
      '/ws/v1': {
        target: 'ws://127.0.0.1:8080',
        ws: true,
      },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    css: true,
    restoreMocks: true,
  },
});
