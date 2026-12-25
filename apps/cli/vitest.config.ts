import { defineProject } from "vitest/config"

export default defineProject({
  // Import effect-comfy from its source, like the type checker does, so the
  // tests need no build and share modules with the fake ComfyUI.
  resolve: { conditions: ["@effect-comfy/source"] },
  ssr: { resolve: { conditions: ["@effect-comfy/source"] } },
  test: {
    name: "cli",
    include: ["test/**/*.test.ts"],
    // Some tests draw a picture of full size, which can take more than the 5 seconds a test gets by
    // default when the machine is busy.
    testTimeout: 30_000,
    setupFiles: ["../../vitest.setup.ts"]
  }
})
