import { defineConfig } from "vitest/config"

// One project per workspace package or app, each with its own vitest.config.ts,
// one for the examples in the library's JSDoc, and one for the repo's scripts.
export default defineConfig({
  test: {
    projects: [
      "packages/*",
      "apps/*",
      "examples",
      "packages/effect-comfy/vitest.docs.config.ts",
      { test: { name: "scripts", include: ["scripts/**/*.test.ts"] } }
    ]
  }
})
