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
    setupFiles: ["../../vitest.setup.ts"]
  }
})
