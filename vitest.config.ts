import { defineConfig } from "vitest/config"

// One project per workspace package or app, each with its own vitest.config.ts,
// and one for the repo's scripts.
export default defineConfig({
  test: {
    projects: ["packages/*", "apps/*", "examples", { test: { name: "scripts", include: ["scripts/**/*.test.ts"] } }]
  }
})
