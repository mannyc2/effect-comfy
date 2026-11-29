import { defineProject } from "vitest/config"

export default defineProject({
  // Import effect-comfy from its source, like the type checker does, so the
  // examples run without a build.
  resolve: { conditions: ["@effect-comfy/source"] },
  ssr: { resolve: { conditions: ["@effect-comfy/source"] } },
  test: {
    name: "examples",
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    setupFiles: ["../vitest.setup.ts"]
  }
})
