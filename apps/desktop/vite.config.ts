import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    sourcemap: true,
  },
  test: {
    clearMocks: true,
    css: true,
    environment: "jsdom",
    restoreMocks: true,
    setupFiles: ["./renderer/test/setup.ts"],
  },
});
