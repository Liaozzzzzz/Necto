import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      // Keep the Go embed target compilable before the first frontend build.
      name: "preserve-wails-embed-placeholder",
      apply: "build",
      closeBundle() {
        const dist = fileURLToPath(new URL("./dist", import.meta.url));
        const placeholder = fileURLToPath(new URL("./dist/.gitkeep", import.meta.url));
        mkdirSync(dist, { recursive: true });
        if (!existsSync(placeholder)) writeFileSync(placeholder, "\n");
      },
    },
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 34115,
    strictPort: true,
  },
  build: {
    target: "es2022",
    sourcemap: false,
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/test/setup.ts",
    css: true,
    restoreMocks: true,
  },
});
