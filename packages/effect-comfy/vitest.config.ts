import { defineProject } from "vitest/config"

export default defineProject({
  test: {
    name: "effect-comfy",
    include: ["test/**/*.test.ts"],
    // Some tests load a module of every node class or start servers, which can take more than the 5 seconds a test gets
    // by default when the machine is busy.
    testTimeout: 30_000,
    setupFiles: ["../../vitest.setup.ts"]
  }
})
