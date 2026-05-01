import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@main": resolve("src/main"),
      "@renderer": resolve("src/renderer"),
      "@shared": resolve("src/shared")
    }
  },
  test: {
    environment: "node",
    environmentMatchGlobs: [["src/renderer/**/*.test.tsx", "jsdom"]],
    globals: true,
    setupFiles: ["src/renderer/test/setup.ts"]
  }
});
