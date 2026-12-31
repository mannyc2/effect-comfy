import { defineProject } from "vitest/config"

export default defineProject({
  resolve: { conditions: ["@effect-comfy/source"] },
  ssr: { resolve: { conditions: ["@effect-comfy/source"] } },
  test: {
    name: "docs",
    // Pages show the tests in `samples`, so they have to pass as well.
    include: ["test/**/*.test.ts", "samples/**/*.test.ts"],
    // Vitest gives a test empty stylesheets otherwise, also as text.
    css: { include: [/\.css\?raw$/] },
    // Some tests render whole pages, which can take more than the 5 seconds a test gets by default when the machine is
    // busy.
    testTimeout: 20_000,
    setupFiles: ["../../vitest.setup.ts"]
  }
})
