import { defineProject } from "vitest/config"

export default defineProject({
  resolve: { conditions: ["@effect-comfy/source"] },
  ssr: { resolve: { conditions: ["@effect-comfy/source"] } },
  test: {
    name: "console-data",
    include: ["test/**/*.test.ts"],
    setupFiles: ["../../vitest.setup.ts"]
  }
})
