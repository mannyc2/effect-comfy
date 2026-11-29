import { defineProject } from "vitest/config"

export default defineProject({
  test: {
    name: "effect-comfy",
    include: ["test/**/*.test.ts"],
    setupFiles: ["../../vitest.setup.ts"]
  }
})
