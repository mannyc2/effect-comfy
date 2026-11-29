import { defineConfig } from "vitest/config"

// One project per workspace package or app, each with its own vitest.config.ts.
export default defineConfig({
  test: {
    projects: ["packages/*", "apps/*"]
  }
})
